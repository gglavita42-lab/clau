import 'dotenv/config'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { pool } from './pool'

const __dirname = dirname(fileURLToPath(import.meta.url))

// Tablas en orden inverso de dependencia para un reset limpio.
const TABLES = [
  'event_report', 'event', 'node',
  'application', 'vote', 'proposal', 'guardian',
  'token_grant', 'treasury_ledger',
  'work_nft', 'reputation_event',
  'approval', 'milestone', 'assignment', 'project_role', 'project', 'contributor',
]

async function main() {
  const reset = process.argv.includes('--reset')
  if (reset) {
    console.log('[migrate] --reset: eliminando tablas existentes…')
    await pool.query(`drop table if exists ${TABLES.join(', ')} cascade;`)
  }

  const sql = readFileSync(join(__dirname, 'schema.sql'), 'utf8')
  await pool.query(sql)
  console.log('[migrate] esquema aplicado ✅')
  await pool.end()
}

main().catch((err) => {
  console.error('[migrate] error:', err.message)
  process.exit(1)
})
