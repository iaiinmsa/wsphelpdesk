export type TipoMensaje = 'ticket' | 'saludo' | 'cortesia'

export interface ResultadoAnalisis {
    tipoMensaje: TipoMensaje
    esProblemaValido: boolean
    asunto: string
    descripcion: string
    categoria: 'Soporte Técnico' | 'Facturación' | 'Accesos' | 'Consulta General' | 'Otro'
    prioridad: 'Baja' | 'Media' | 'Alta'
    transcripcion: string
}

export interface EntradaUsuario {
    texto?: string
    audioBase64?: string
    mimeType?: string
}

export type EstadoConexion = 'conectando' | 'esperando_qr' | 'conectado'