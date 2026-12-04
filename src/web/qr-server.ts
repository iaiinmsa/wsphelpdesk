import http from 'node:http'
import { env } from '../config/env.js'
import type { EstadoConexion } from '../types/ticket.js'

let qrDataUrl: string | null = null
let estadoConexion: EstadoConexion = 'conectando'

export function actualizarEstadoQr(estado: EstadoConexion, qr: string | null = null): void {
    estadoConexion = estado
    qrDataUrl = qr
}

export function iniciarServidorQr(): void {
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
                        <p>Enviando solicitudes a <b>${env.helpdeskEmail}</b></p>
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

    server.listen(env.port, () => {
        console.log(`Panel QR disponible en http://localhost:${env.port}`)
    })
}