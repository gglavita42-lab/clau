import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import pg from 'pg'

// El .env vive en la raíz del proyecto (lo comparte el frontend Vite),
// tres niveles por encima de server/src/db. Lo cargamos por ruta absoluta
// para que funcione sin importar desde dónde se ejecute (tsx, vitest, etc.).
const __dirname = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: join(__dirname, '../../../.env') })

const { Pool } = pg

const DATABASE_URL = process.env.DATABASE_URL || ''
if (!DATABASE_URL) {
  console.warn('[db] DATABASE_URL no está definida. Revisa tu .env en la raíz del proyecto.')
}

// Azure PostgreSQL exige SSL. Lo activamos solo cuando hace falta
// (host de Azure o sslmode=require); en local queda sin SSL.
const needsSsl =
  /sslmode=require/i.test(DATABASE_URL) ||
  /\.postgres\.database\.azure\.com/i.test(DATABASE_URL) ||
  process.env.PGSSL === 'true'

export const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
})

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(text, params as any[])
}
