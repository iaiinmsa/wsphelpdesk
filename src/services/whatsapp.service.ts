import { rm } from 'node:fs/promises'
import makeWASocket, {
    DisconnectReason,
    useMultiFileAuthState,
    downloadMediaMessage
} from '@whiskeysockets/baileys'
import { Boom } from '@hapi/boom'
import QRCode from 'qrcode'
import { env } from '../config/env.js'
import { actualizarEstadoQr } from '../web/qr-server.js'
import { analizarSolicitudConGroq } from './groq.service.js'
import { enviarCorreoHelpdesk } from './mail.service.js'
import type { EntradaUsuario } from '../types/ticket.js'

export async function connectToWhatsApp(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys')

    const sock = makeWASocket({
        auth: state
    })

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update

        if (qr) {
            const qrUrl = await QRCode.toDataURL(qr)
            actualizarEstadoQr('esperando_qr', qrUrl)
        }

        if (connection === 'close') {
            actualizarEstadoQr('conectando', null)

            const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode
            if (statusCode === DisconnectReason.loggedOut) {
                console.log('Sesión cerrada (401). Eliminando credenciales antiguas...')
                await rm('auth_info_baileys', { recursive: true, force: true })
            }
            console.log('Reconectando con WhatsApp...')
            void connectToWhatsApp()
        } else if (connection === 'open') {
            actualizarEstadoQr('conectado', null)
            console.log(`¡Bot conectado! Los tickets se enviarán a ${env.helpdeskEmail} desde ${env.mailRemitente}`)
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
                let entrada: EntradaUsuario = { texto }

                if (audioMsg) {
                    await sock.sendPresenceUpdate('composing', jid)
                    console.log(`Descargando nota de voz de +${telefono}...`)
                    const buffer = await downloadMediaMessage(m, 'buffer', {})
                    entrada = {
                        audioBase64: buffer.toString('base64'),
                        mimeType: audioMsg.mimetype ?? undefined
                    }
                } else {
                    console.log(`Mensaje recibido de +${telefono}: "${texto}"`)
                }

                const analisis = await analizarSolicitudConGroq(entrada)

                // Agradecimientos, "ok", despedidas -> se ignoran por completo (sin correo y sin spam)
                if (analisis.tipoMensaje === 'cortesia') {
                    console.log(`Mensaje de cortesía ignorado de +${telefono}: "${analisis.transcripcion}"`)
                    continue
                }

                // Saludos solos ("Hola") -> guía breve sin abrir ticket
                if (analisis.tipoMensaje === 'saludo') {
                    await sock.sendMessage(jid, {
                        text: '👋 ¡Hola! Soy el asistente de soporte. Por favor, envíame en un solo mensaje de texto o nota de voz tu problema o solicitud para generar tu ticket.'
                    })
                    continue
                }

                await sock.sendPresenceUpdate('composing', jid)
                await enviarCorreoHelpdesk({ ticket: analisis, telefono, nombre })

                await sock.sendMessage(jid, {
                    text: `✅ *Ticket enviado a soporte*\n\n*Asunto:* ${analisis.asunto}\n*Categoría:* ${analisis.categoria}\n*Prioridad:* ${analisis.prioridad}\n\nHemos derivado tu caso a nuestro equipo de Helpdesk. Te contactaremos por este medio.`
                })

                console.log(`Correo enviado a ${env.helpdeskEmail} -> [${analisis.prioridad}] ${analisis.asunto}`)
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