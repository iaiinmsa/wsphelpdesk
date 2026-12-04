import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(__dirname, '../../.env') })

const requeridas = [
    'GROQ_API_KEY',
    'AZURE_TENANT_ID',
    'AZURE_CLIENT_ID',
    'AZURE_CLIENT_SECRET',
    'MAIL_REMITENTE'
] as const

const faltantes = requeridas.filter((key) => !process.env[key]?.trim())
if (faltantes.length > 0) {
    throw new Error(`Faltan variables obligatorias en .env: ${faltantes.join(', ')}`)
}

export const env = {
    groqApiKey: process.env.GROQ_API_KEY!.trim(),
    helpdeskEmail: (process.env.HELPDESK_EMAIL || 'helpdesk@iargo.hn').trim(),
    azureTenantId: process.env.AZURE_TENANT_ID!.trim(),
    azureClientId: process.env.AZURE_CLIENT_ID!.trim(),
    azureClientSecret: process.env.AZURE_CLIENT_SECRET!.trim(),
    mailRemitente: process.env.MAIL_REMITENTE!.trim(),
    port: Number(process.env.PORT) || 3000
}