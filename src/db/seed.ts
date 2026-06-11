import 'dotenv/config'
import { pool, query } from './pool'

// Seed — Proyecto Odoo (datos de arranque, sección 15 del BUILD).
// El PO se toma de PO_WALLET_PUBKEYS (primer valor) o un placeholder.
const PO_PUBKEY =
  (process.env.PO_WALLET_PUBKEYS ?? '').split(',')[0]?.trim() ||
  'GINSERTAYOURPOPUBKEYHERE000000000000000000000000000000000'

async function main() {
  console.log('[seed] creando proyecto Odoo de ejemplo…')

  const { rows: proj } = await query(
    `insert into project (titulo, descripcion, area, partner, presupuesto_total, es_publico, estado, created_by)
     values ($1,$2,$3,$4,$5,true,'Published',$6) returning *`,
    [
      'Implementación de Odoo — [CLIENTE]',
      'Puesta en marcha de Odoo: entorno, módulos base y módulos clave.',
      'ERP',
      'Odoo',
      100,
      PO_PUBKEY,
    ],
  )
  const project = proj[0]

  const { rows: role } = await query(
    `insert into project_role (project_id, nombre_rol) values ($1,'Dev') returning *`,
    [project.id],
  )

  await query(
    `insert into milestone (project_id, project_role_id, titulo, criterio_aceptacion, monto, orden)
     values
       ($1,$2,'Entorno + módulos base','acceso funcional verificado',40,1),
       ($1,$2,'Módulos clave (ventas/inventario)','flujos de prueba pasan',60,2)`,
    [project.id, role[0].id],
  )

  console.log(`[seed] listo ✅  proyecto ${project.id} (PO: ${PO_PUBKEY})`)
  await pool.end()
}

main().catch((err) => {
  console.error('[seed] error:', err.message)
  process.exit(1)
})
