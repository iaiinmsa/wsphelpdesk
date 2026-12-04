import { env } from '../config/env.js'
import type { ResultadoAnalisis } from '../types/ticket.js'

let cachedToken: string | null = null
let tokenExpirationTime = 0

async function getAccessToken(): Promise<string> {
    if (cachedToken && Date.now() < tokenExpirationTime) {
        return cachedToken
    }

    const url = `https://login.microsoftonline.com/${env.azureTenantId}/oauth2/v2.0/token`
    const params = new URLSearchParams({
        client_id: env.azureClientId,
        client_secret: env.azureClientSecret,
        scope: 'https://graph.microsoft.com/.default',
        grant_type: 'client_credentials'
    })

    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params
    })

    if (!response.ok) {
        throw new Error(`Error obteniendo token Microsoft (${response.status}): ${await response.text()}`)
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

export async function enviarCorreoHelpdesk(datos: {
    ticket: ResultadoAnalisis
    telefono: string
    nombre: string
}): Promise<void> {
    const { ticket, telefono, nombre } = datos
    const token = await getAccessToken()

    const mailUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(env.mailRemitente)}/sendMail`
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

    const response = await fetch(mailUrl, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            message: {
                subject: asuntoCorreo,
                body: { contentType: 'HTML', content: contenidoHtml },
                toRecipients: [{ emailAddress: { address: env.helpdeskEmail } }]
            },
            saveToSentItems: true
        })
    })

    if (!response.ok) {
        throw new Error(`Error enviando correo por Graph (${response.status}): ${await response.text()}`)
    }
}