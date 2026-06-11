import 'express'

// Añade el contexto de wallet a cada request.
declare global {
  namespace Express {
    interface Request {
      pubkey?: string
      isPO?: boolean
    }
  }
}

export {}
