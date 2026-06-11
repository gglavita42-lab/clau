// Inspección de SOLO LECTURA de una base PostgreSQL (p. ej. harmony en Azure).
// Uso:  AZURE_DATABASE_URL="postgresql://user:pass@host:5432/harmony?sslmode=require" node scripts/inspect.mjs
// No crea ni modifica nada: solo consulta el catálogo.
import pg from 'pg'

const url = process.env.AZURE_DATABASE_URL
if (!url) {
  console.error('Falta AZURE_DATABASE_URL')
  process.exit(1)
}

const pool = new pg.Pool({
  connectionString: url,
  ssl: { rejectUnauthorized: false }, // Azure exige SSL
})

try {
  const { rows: info } = await pool.query(
    'select current_database() as db, current_user as usuario, version() as version',
  )
  console.log(`\n📦 Base: ${info[0].db}  ·  usuario: ${info[0].usuario}`)
  console.log(`   ${info[0].version.split(',')[0]}\n`)

  const { rows: schemas } = await pool.query(
    `select schema_name from information_schema.schemata
      where schema_name not in ('pg_catalog','information_schema')
        and schema_name not like 'pg_%'
      order by schema_name`,
  )
  console.log('🗂️  Esquemas:', schemas.map((s) => s.schema_name).join(', ') || '(ninguno propio)')

  const { rows: tables } = await pool.query(
    `select table_schema, table_name,
            (select count(*) from information_schema.columns c
              where c.table_schema = t.table_schema and c.table_name = t.table_name) as columnas
       from information_schema.tables t
      where table_type = 'BASE TABLE'
        and table_schema not in ('pg_catalog','information_schema')
      order by table_schema, table_name`,
  )

  if (tables.length === 0) {
    console.log('\n✅ No hay tablas de usuario: la base está vacía.\n')
  } else {
    console.log(`\n📋 Tablas existentes (${tables.length}):`)
    for (const t of tables) {
      console.log(`   - ${t.table_schema}.${t.table_name}  (${t.columnas} columnas)`)
    }
    console.log('')
  }
} catch (e) {
  console.error('❌ Error de conexión/consulta:', e.message)
  process.exit(1)
} finally {
  await pool.end()
}
