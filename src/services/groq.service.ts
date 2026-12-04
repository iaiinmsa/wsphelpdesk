import { env } from '../config/env.js'
import type { EntradaUsuario, ResultadoAnalisis, TipoMensaje } from '../types/ticket.js'

const SALUDOS_SOLOS = new Set([
    'hola', 'holaa', 'holaaa', 'buenas', 'buenos dias', 'buenas tardes',
    'buenas noches', 'que tal', 'saludos', 'hi', 'hello', 'hey', 'buen dia'
])

const CORTESIAS_SOLAS = new Set([
    'gracias', 'muchas gracias', 'mil gracias', 'muchisimas gracias', 'thank you',
    'thanks', 'ok', 'okay', 'okei', 'listo', 'perfecto', 'excelente', 'genial',
    'enterado', 'de acuerdo', 'esta bien', 'vale', 'va', 'super', 'bien',
    'adios', 'bye', 'hasta luego', 'nos vemos', 'feliz dia', 'feliz tarde',
    'feliz noche', 'bendiciones', 'igualmente', 'de nada', 'ya quedo', 'ya esta'
])

function normalizarTexto(texto: string): string {
    return texto
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '') // quitar tildes
        .replace(/[^\w\s]/g, '')          // quitar signos y emojis
        .replace(/\s+/g, ' ')
        .trim()
}

function detectarMensajeSinTicket(texto: string): TipoMensaje | null {
    const limpio = normalizarTexto(texto)
    if (!limpio) return 'cortesia'
    if (SALUDOS_SOLOS.has(limpio)) return 'saludo'
    if (CORTESIAS_SOLAS.has(limpio)) return 'cortesia'
    return null
}

function crearRespuestaVacia(tipoMensaje: TipoMensaje, transcripcion: string): ResultadoAnalisis {
    return {
        tipoMensaje,
        esProblemaValido: false,
        asunto: '',
        descripcion: '',
        categoria: 'Consulta General',
        prioridad: 'Baja',
        transcripcion
    }
}

async function transcribirAudioGroq(audioBase64: string): Promise<string> {
    const audioBuffer = Buffer.from(audioBase64, 'base64')
    const formData = new FormData()
    formData.append('file', new Blob([new Uint8Array(audioBuffer)], { type: 'audio/ogg' }), 'audio.ogg')
    formData.append('model', 'whisper-large-v3-turbo')
    formData.append('language', 'es')

    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.groqApiKey}` },
        body: formData
    })

    if (!res.ok) {
        throw new Error(`Error transcribiendo audio en Groq (${res.status}): ${await res.text()}`)
    }

    const data = (await res.json()) as { text?: string }
    return data.text?.trim() ?? ''
}

export async function analizarSolicitudConGroq(entrada: EntradaUsuario): Promise<ResultadoAnalisis> {
    const textoUsuario = entrada.audioBase64
        ? await transcribirAudioGroq(entrada.audioBase64)
        : (entrada.texto?.trim() ?? '')

    // 1. Filtro rápido local: evita gastar cuota y evita crear tickets vacíos
    const filtroLocal = detectarMensajeSinTicket(textoUsuario)
    if (filtroLocal) {
        return crearRespuestaVacia(filtroLocal, textoUsuario)
    }

    // 2. Clasificación y extracción con Llama 3.3 en Groq
    try {
        const prompt = `Eres un asistente de mesa de ayuda (Helpdesk). Analiza el mensaje del usuario.
Clasifica el campo "tipoMensaje" estrictamente en una de estas tres opciones:
- "saludo": si es únicamente un saludo inicial sin plantear ningún problema ni solicitud (ej: "Hola, buenas tardes, ¿cómo están?").
- "cortesia": si es un agradecimiento, confirmación o despedida sin abrir un caso nuevo (ej: "Muchas gracias por la ayuda", "Ok perfecto, feliz tarde", "Ya se solucionó, gracias").
- "ticket": si reporta un problema, falla, duda, solicitud de soporte, acceso o facturación.

Si "tipoMensaje" es "saludo" o "cortesia", pon "esProblemaValido": false.
Si "tipoMensaje" es "ticket", pon "esProblemaValido": true y completa los campos.

Responde ÚNICAMENTE con un JSON válido con esta estructura exacta:
{
  "tipoMensaje": "ticket | saludo | cortesia",
  "esProblemaValido": true,
  "asunto": "Título breve y claro del problema",
  "descripcion": "Descripción detallada y profesional del problema reportado",
  "categoria": "Soporte Técnico | Facturación | Accesos | Consulta General | Otro",
  "prioridad": "Baja | Media | Alta"
}`

        const chatRes = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${env.groqApiKey}`,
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
                const parsed = JSON.parse(content) as Omit<ResultadoAnalisis, 'transcripcion'>
                return {
                    ...parsed,
                    esProblemaValido: parsed.tipoMensaje === 'ticket',
                    transcripcion: textoUsuario
                }
            }
        }
    } catch (err) {
        console.warn('Groq falló temporalmente, usando respaldo directo sin IA:', err)
    }

    // 3. Respaldo directo si Groq llegara a saturarse (ya pasó el filtro de saludos/gracias)
    return {
        tipoMensaje: 'ticket',
        esProblemaValido: true,
        asunto: textoUsuario.slice(0, 60),
        descripcion: textoUsuario,
        categoria: 'Consulta General',
        prioridad: 'Media',
        transcripcion: textoUsuario
    }
}