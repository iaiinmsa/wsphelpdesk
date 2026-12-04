import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { rm } from 'node:fs/promises'
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState,
    downloadMediaMessage
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import QRCode from 'qrcode'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, '../.env') })

const {
    GEMINI_API_KEY,
    HELPDESK_EMAIL = 'helpdesk@iargo.hn',
    AZURE_TENANT_ID,
    AZURE_CLIENT_ID,
    AZURE_CLIENT_SECRET,
    MAIL_REMITENTE
} = process.env

const faltantes = [
    'GEMINI_API_KEY',
    'AZURE_TENANT_ID',
    'AZURE_CLIENT_ID',
    'AZURE_CLIENT_SECRET',
    'MAIL_REMITENTE'
].filter((k) => !process.env[k]?.trim())

if (faltantes.length > 0) {
    throw new Error(`Faltan o están vacías en el .env: ${faltantes.join(', ')}`)
}

interface ResultadoAnalisis {
    esProblemaValido: boolean
    asunto: string
    descripcion: string
    categoria: 'Soporte Técnico' | 'Facturación' | 'Accesos' | 'Consulta General' | 'Otro'
    prioridad: 'Baja' | 'Media' | 'Alta'
    transcripcion: string
}

interface EntradaUsuario {
    texto?: string
    audioBase64?: string
    mimeType?: string
}

// Caché del token de Microsoft Graph (igual que en tu servicio de NestJS)
let cachedToken: string | null = null
let tokenExpirationTime = 0

async function getAccessToken(): Promise<string> {
    if (cachedToken && Date.now() < tokenExpirationTime) {
        return cachedToken
    }

    const url = `https://login.microsoftonline.com/${AZURE_TENANT_ID}/oauth2/v2.0/token`
    const params = new URLSearchParams({
        client_id: AZURE_CLIENT_ID!,
        client_secret: AZURE_CLIENT_SECRET!,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials'
    })

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params
    })

    if (!response.ok) {
        throw new Error(`Error obteniendo token de Microsoft (${response.status}): ${await response.text()}`)
    }

    const data = (await response.json()) as { access_token: string; expires_in: number }
    cachedToken = data.access_token
    tokenExpirationTime = Date.now() + data.expires_in * 1000 - 60000

    return cachedToken
}

function escapeHtml(texto: string): string {
    return texto
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>')
}

async function enviarCorreoGraph(datos: {
    ticket: ResultadoAnalisis
    telefono: string
    nombre: string
}): Promise<void> {
    const { ticket, telefono, nombre } = datos
    const token = await getAccessToken()

    const mailUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(MAIL_REMITENTE!)}/sendMail`
    const asuntoCorreo = `[${ticket.prioridad}] ${ticket.asunto} (+${telefono})`

    const contenidoHtml = `
        <div style="font-family: Arial, sans-serif; color: #222; line-height: 1.5;">
            <h2 style="color: #005a9e; margin-bottom: 8px;">Nuevo ticket recibido vía WhatsApp</h2>
            <table style="border-collapse: collapse; margin-bottom: 16px;">
                <tr><td style="padding: 4px 12px 4px 0;"><b>Usuario:</b></td><td>${escapeHtml(nombre)}</td></tr>
                <tr><td style="padding: 4px 12px 4px 0;"><b>Teléfono:</b></td><td>+${escapeHtml(telefono)}</td></tr>
                <tr><td style="padding: 4px 12px 4px 0;"><b>Categoría:</b></td><td>${escapeHtml(ticket.categoria)}</td></tr>
                <tr><td style="padding: 4px 12px 4px 0;"><b>Prioridad:</b></td><td><b>${escapeHtml(ticket.prioridad)}</b></td></tr>
            </table>
            <h3 style="margin-bottom: 4px;">Descripción del problema</h3>
            <p style="background: #f4f6f8; padding: 12px; border-radius: 6px;">${escapeHtml(ticket.descripcion)}</p>
            <h3 style="margin-bottom: 4px;">Mensaje / Transcripción original</h3>
            <blockquote style="border-left: 3px solid #005a9e; margin: 0; padding-left: 12px; color: #555;">
                "${escapeHtml(ticket.transcripcion)}"
            </blockquote>
        </div>
    `

    const mailBody = {
        message: {
            subject: asuntoCorreo,
            body: {
                contentType: 'HTML',
                content: contenidoHtml
            },
            toRecipients: [{ emailAddress: { address: HELPDESK_EMAIL } }]
        },
        saveToSentItems: true
    }

    const response = await fetch(mailUrl, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(mailBody)
    })

    if (!response.ok) {
        throw new Error(`Error enviando correo por Graph (${response.status}): ${await response.text()}`)
    }
}

let qrDataUrl: string | null = null
let estadoConexion: 'conectando' | 'esperando_qr' | 'conectado' = 'conectando'

const server = http.createServer((req, res) => {
    if (req.url === '/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ estado: estadoConexion, qr: qrDataUrl }))
        return
    }

    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Vincular Bot Helpdesk</title>
    <style>
        body {
            font-family: system-ui, -apple-system, sans-serif;
            display: flex;
            justify-content: center;
            align-items: center;
            height: 100vh;
            margin: 0;
            background-color: #f0f2f5;
        }
        .card {
            background: white;
            padding: 2rem;
            border-radius: 16px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.1);
            text-align: center;
            max-width: 360px;
            width: 90%;
        }
        h2 { margin-top: 0; color: #111b21; }
        p { color: #54656f; font-size: 0.95rem; }
        img { width: 260px; height: 260px; margin: 1rem 0; border-radius: 8px; }
        .ok { color: #008069; font-weight: 600; font-size: 1.1rem; }
    </style>
</head>
<body>
    <div class="card">
        <h2>Bot Helpdesk IARGO</h2>
        <div id="contenido">
            <p>Conectando con los servidores de WhatsApp...</p>
        </div>
    </div>
    <script>
        async function actualizarEstado() {
            try {
                const res = await fetch('/status');
                const data = await res.json();
                const contenedor = document.getElementById('contenido');

                if (data.estado === 'esperando_qr' && data.qr) {
                    contenedor.innerHTML = \`
                        <p>Abre WhatsApp en tu teléfono → <b>Dispositivos vinculados</b> → <b>Vincular un dispositivo</b></p>
                        <img src="\${data.qr}" alt="Código QR de WhatsApp" />
                        <p><small>El código se actualiza automáticamente si expira.</small></p>
                    \`;
                } else if (data.estado === 'conectado') {
                    contenedor.innerHTML = \`
                        <p class="ok">✅ ¡Bot conectado y atendiendo tickets!</p>
                        <p>Enviando solicitudes a <b>${HELPDESK_EMAIL}</b></p>
                    \`;
                } else {
                    contenedor.innerHTML = '<p>Conectando con los servidores de WhatsApp...</p>';
                }
            } catch (err) {
                console.error(err);
            }
        }
        actualizarEstado();
        setInterval(actualizarEstado, 2000);
    </script>
</body>
</html>`)
})

server.listen(3000, () => {
    console.log('Panel QR disponible en http://localhost:3000')
})


async function analizarSolicitudConGroq(entrada: EntradaUsuario): Promise<ResultadoAnalisis> {
    let textoUsuario = entrada.texto ?? ''

    // 1. Si es nota de voz, transcribir con Whisper en Groq
    if (entrada.audioBase64) {
        if (!GROQ_API_KEY) {
            throw new Error('Falta GROQ_API_KEY para transcribir notas de voz')
        }

        const audioBuffer = Buffer.from(entrada.audioBase64, 'base64')
        const formData = new FormData()
        formData.append('file', new Blob([new Uint8Array(audioBuffer)], { type: 'audio/ogg' }), 'audio.ogg')
        formData.append('model', 'whisper-large-v3-turbo')
        formData.append('language', 'es')

        const whisperRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
            body: formData
        })

        if (!whisperRes.ok) {
            throw new Error(`Error transcribiendo audio (${whisperRes.status}): ${await whisperRes.text()}`)
        }

        const whisperData = (await whisperRes.json()) as { text?: string }
        textoUsuario = whisperData.text?.trim() ?? ''
    }

    if (!textoUsuario) {
        return {
            esProblemaValido: false,
            asunto: '',
            descripcion: '',
            categoria: 'Consulta General',
            prioridad: 'Baja',
            transcripcion: ''
        }
    }

    // 2. Estructurar el ticket con Llama 3.3 en Groq (si hay API Key)
    if (GROQ_API_KEY) {
        try {
            const prompt = `Eres un asistente de mesa de ayuda (Helpdesk). Analiza el mensaje del usuario.
Si es únicamente un saludo vacío sin ningún problema, solicitud o consulta (ejemplo: "Hola", "Buenos días"), marca "esProblemaValido": false.
Si describe un problema, falla, duda o solicitud, marca "esProblemaValido": true y extrae los datos del ticket.

Responde ÚNICAMENTE con un JSON válido con esta estructura exacta:
{
  "esProblemaValido": true,
  "asunto": "Título breve y claro del problema",
  "descripcion": "Descripción detallada y profesional del problema reportado",
  "categoria": "Soporte Técnico | Facturación | Accesos | Consulta General | Otro",
  "prioridad": "Baja | Media | Alta",
  "transcripcion": "Texto literal del mensaje"
}`

            const chatRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${GROQ_API_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    model: 'llama-3.3-70b-versatile',
                    response_format: { type: 'json_object' },
                    messages: [
                        { role: 'system', content: prompt },
                        { role: 'user', content: textoUsuario }
                    ]
                })
            })

            if (chatRes.ok) {
                const chatData = (await chatRes.json()) as {
                    choices?: Array<{ message?: { content?: string } }>
                }
                const content = chatData.choices?.[0]?.message?.content
                if (content) {
                    const parsed = JSON.parse(content) as ResultadoAnalisis
                    parsed.transcripcion = textoUsuario
                    return parsed
                }
            }
        } catch (err) {
            console.warn('Groq falló temporalmente, enviando ticket directo sin IA:', err)
        }
    }

    // 3. Respaldo automático sin IA: envía el ticket directo con el texto del usuario
    return {
        esProblemaValido: true,
        asunto: textoUsuario.slice(0, 60),
        descripcion: textoUsuario,
        categoria: 'Consulta General',
        prioridad: 'Media',
        transcripcion: textoUsuario
    }
}


async function analizarSolicitudConGemini(entrada: EntradaUsuario): Promise<ResultadoAnalisis> {
    const prompt = `Eres un asistente de mesa de ayuda (Helpdesk). Analiza el mensaje o nota de voz del usuario.
Si el mensaje es únicamente un saludo vacío sin ningún problema, solicitud o consulta (ejemplo: "Hola", "Buenos días"), marca "esProblemaValido": false.
Si describe un problema, falla, duda o solicitud, marca "esProblemaValido": true y extrae los datos del ticket.

Responde ÚNICAMENTE con un JSON válido con esta estructura exacta:
{
  "esProblemaValido": true,
  "asunto": "Título breve y claro del problema",
  "descripcion": "Descripción detallada y profesional del problema reportado",
  "categoria": "Soporte Técnico | Facturación | Accesos | Consulta General | Otro",
  "prioridad": "Baja | Media | Alta",
  "transcripcion": "Texto literal del mensaje o transcripción exacta del audio"
}`

    const parts: Array<Record<string, unknown>> = [{ text: prompt }]

    if (entrada.texto) {
        parts.push({ text: `Mensaje del usuario: ${entrada.texto}` })
    } else if (entrada.audioBase64) {
        parts.push({
            inlineData: {
                mimeType: entrada.mimeType || 'audio/ogg; codecs=opus',
                data: entrada.audioBase64
            }
        })
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${GEMINI_API_KEY}`

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
                responseMimeType: 'application/json'
            }
        })
    })

    if (!response.ok) {
        throw new Error(`Error Gemini (${response.status}): ${await response.text()}`)
    }

    const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    const jsonText = data.candidates?.[0]?.content?.parts?.[0]?.text

    if (!jsonText) {
        throw new Error('Gemini no devolvió una respuesta válida')
    }

    return JSON.parse(jsonText) as ResultadoAnalisis
}



async function connectToWhatsApp(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys')

    const sock = makeWASocket({
        auth: state
    })

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update

        if (qr) {
            qrDataUrl = await QRCode.toDataURL(qr)
            estadoConexion = 'esperando_qr'
        }

        if (connection === 'close') {
            qrDataUrl = null
            estadoConexion = 'conectando'

            const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode
            if (statusCode === DisconnectReason.loggedOut) {
                console.log('Sesión cerrada (401). Eliminando credenciales antiguas...')
                await rm('auth_info_baileys', { recursive: true, force: true })
            }
            console.log('Reconectando con WhatsApp...')
            void connectToWhatsApp()
        } else if (connection === 'open') {
            qrDataUrl = null
            estadoConexion = 'conectado'
            console.log(`¡Bot conectado! Los tickets se enviarán a ${HELPDESK_EMAIL} desde ${MAIL_REMITENTE}`)
        }
    })

    sock.ev.on('messages.upsert', async (event) => {
        if (event.type !== 'notify') return

        for (const m of event.messages) {
            if (!m.message || m.key.fromMe) continue

            const jid = m.key.remoteJid
            if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast' || jid.endsWith('@newsletter')) {
                continue
            }

            const texto =
                m.message.conversation ??
                m.message.extendedTextMessage?.text ??
                undefined
            const audioMsg = m.message.audioMessage

            if (!texto && !audioMsg) continue

            const rawJid = (m.key as { remoteJidAlt?: string }).remoteJidAlt || jid
            const telefono = rawJid.split('@')[0]
            const nombre = m.pushName || 'Usuario WhatsApp'

            try {
                await sock.sendPresenceUpdate('composing', jid)

                let entrada: EntradaUsuario = { texto }
                if (audioMsg) {
                    console.log(`Descargando nota de voz de +${telefono}...`)
                    const buffer = await downloadMediaMessage(m, 'buffer', {})
                    entrada = {
                        audioBase64: buffer.toString('base64'),
                        mimeType: audioMsg.mimetype ?? undefined
                    }
                } else {
                    console.log(`Mensaje recibido de +${telefono}: "${texto}"`)
                }

                const analisis = await analizarSolicitudConGemini(entrada)

                if (!analisis.esProblemaValido) {
                    await sock.sendMessage(jid, {
                        text: '👋 ¡Hola! Soy el asistente de soporte. Por favor, cuéntame cuál es tu problema o solicitud en un mensaje de texto o nota de voz para generar tu ticket.'
                    })
                    continue
                }

                await enviarCorreoGraph({ ticket: analisis, telefono, nombre })

                await sock.sendMessage(jid, {
                    text: `✅ *Ticket enviado a soporte*\n\n*Asunto:* ${analisis.asunto}\n*Categoría:* ${analisis.categoria}\n*Prioridad:* ${analisis.prioridad}\n\nHemos derivado tu caso a nuestro equipo de Helpdesk. Te contactaremos por este medio.`
                })

                console.log(`Correo enviado a ${HELPDESK_EMAIL} -> [${analisis.prioridad}] ${analisis.asunto}`)
            } catch (error) {
                console.error(`Error procesando mensaje de +${telefono}:`, error)
                await sock.sendMessage(jid, {
                    text: '⚠️ Ocurrió un error al registrar tu solicitud. Por favor, intenta enviarla nuevamente en unos momentos.'
                })
            } finally {
                await sock.sendPresenceUpdate('paused', jid)
            }
        }
    })

    sock.ev.on('creds.update', saveCreds)
}

void connectToWhatsApp()