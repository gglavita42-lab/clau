import express from 'express'
import cors from 'cors'
import { walletContext } from './auth'
import { api } from './routes'

// App de Express (separada del listen para poder testearla con supertest).
export function createApp() {
  const app = express()
  app.use(cors())
  app.use(express.json())
  app.use(walletContext)
  app.use('/api', api)

  // Manejo de errores uniforme.
  app.use((err: any, _req: any, res: any, _next: any) => {
    console.error('[api error]', err?.message)
    res.status(500).json({ error: err?.message ?? 'Error interno' })
  })

  return app
}
