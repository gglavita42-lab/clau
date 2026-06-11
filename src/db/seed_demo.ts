import { createHash } from 'node:crypto'
import { pool, query } from './pool'

// Seed de DEMO: llena todas las secciones con ~14 ejemplos para mostrar el DAO.
const PO =
  (process.env.PO_WALLET_PUBKEYS || '').split(',')[0]?.trim() ||
  'GCLCSPTNQFPODOE4BVWRQTIURZ5KTOBPEKAX2R5QPZZIZINLMSJG3E7X'
const JOHNSY = 'GCBFFVUO5V3AXX3HQIEP56G2VLWBQR7KWNYRWNLBG2N537AB7ZSUHDNP'

const pk = (i: number) => ('GDEMO' + String(i).padStart(2, '0')).padEnd(56, 'X')
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

const names = ['Johnsy', 'María', 'Lucas', 'Sofía', 'Mateo', 'Valentina', 'Tomás', 'Camila', 'Benjamín', 'Isabella', 'Thiago', 'Martina', 'Joaquín', 'Renata']
const espec = [['Backend'], ['Frontend'], ['Diseño'], ['Datos'], ['DevOps'], ['Producto'], ['QA'], ['Soroban'], ['UX'], ['Growth'], ['Legal'], ['Ops'], ['Analítica'], ['Comunidad']]
const wallets = names.map((_, i) => (i === 0 ? JOHNSY : pk(i)))
const baseScore = [320, 180, 140, 260, 90, 210, 70, 300, 120, 200, 60, 160, 110, 240]

const partners = ['Odoo', 'Shopify', 'SAP', 'HubSpot', 'Stellar', 'Etherfuse', 'Mercado Libre', 'WooCommerce', 'Zoho', 'Tiendanube', 'Defindex', 'Blend', 'Soroswap', 'PYME Andina']
const acciones = ['Implementación', 'Integración', 'Migración', 'Automatización', 'Optimización']
const tipos = ['Operativo', 'Ecosistema', 'Comunitario']
const estados = ['Done', 'Published', 'InProgress', 'Done', 'Published', 'Done', 'InProgress', 'Published', 'Done', 'Published', 'InProgress', 'Done', 'Published', 'Done']

const ciudades = [
  ['Buenos Aires', 'AR'], ['Bogotá', 'CO'], ['Ciudad de México', 'MX'], ['Lima', 'PE'],
  ['Santiago', 'CL'], ['Montevideo', 'UY'], ['São Paulo', 'BR'], ['Madrid', 'ES'],
  ['Miami', 'US'], ['Quito', 'EC'], ['Asunción', 'PY'], ['La Paz', 'BO'],
  ['Caracas', 'VE'], ['San José', 'CR'],
]

const propuestas = [
  ['Financiar el Zelena Day global', 'treasury'],
  ['Aprobar integración con Soroswap', 'project'],
  ['Subir el reparto a contribuidores T3', 'governance'],
  ['Abrir nodo en Medellín', 'general'],
  ['Fondo de continuidad para QA', 'treasury'],
  ['Estandarizar el 8-Step Flow', 'governance'],
  ['Patrocinar hackathon Stellar LATAM', 'treasury'],
  ['Crear rol de Embajador', 'governance'],
  ['Migrar Harmony a mainnet', 'governance'],
  ['Beca para proyecto educativo', 'treasury'],
  ['Integrar pagos con Etherfuse', 'project'],
  ['Programa de mentores', 'general'],
  ['Reglas de reputación v2', 'governance'],
  ['Alianza con cámara de PYMEs', 'general'],
]

async function main() {
  console.log('[demo] sembrando datos de ejemplo…')

  // 1) Contribuidores
  const cid: string[] = []
  for (let i = 0; i < names.length; i++) {
    const { rows } = await query(
      `insert into contributor (wallet_pubkey, nombre, especialidades, discord_handle)
       values ($1,$2,$3,$4)
       on conflict (wallet_pubkey) do update set nombre = excluded.nombre, discord_handle = excluded.discord_handle
       returning id`,
      [wallets[i], names[i], espec[i], names[i].toLowerCase() + '#' + (1000 + i * 7)],
    )
    cid.push(rows[0].id)
  }

  // 2) Proyectos + roles + asignaciones + milestones
  const pid: string[] = []
  const rid: string[] = []
  for (let i = 0; i < 14; i++) {
    const tipo = tipos[i % 3]
    const { rows: pr } = await query(
      `insert into project (titulo, descripcion, area, partner, presupuesto_total, es_publico, estado, tipo, created_by)
       values ($1,$2,'ERP/Comercio',$3,100,true,$4,$5,$6) returning id`,
      [`${acciones[i % acciones.length]} ${partners[i]}`, `Proyecto con ${partners[i]} para una PYME importadora.`, partners[i], estados[i], tipo, PO],
    )
    pid.push(pr[0].id)
    const { rows: rr } = await query(
      `insert into project_role (project_id, nombre_rol) values ($1,'Dev') returning id`,
      [pr[0].id],
    )
    rid.push(rr[0].id)
    const { rows: ar } = await query(
      `insert into assignment (project_id, project_role_id, contributor_id) values ($1,$2,$3) returning id`,
      [pr[0].id, rr[0].id, cid[i]],
    )
    const done = estados[i] === 'Done'
    const inprog = estados[i] === 'InProgress'
    const m1Estado = done || inprog ? 'Released' : 'Pending'
    const m2Estado = done ? 'Released' : inprog ? 'Submitted' : 'Pending'
    await query(
      `insert into milestone (project_id, project_role_id, assignment_id, titulo, monto, orden, estado, quality, tx_hash)
       values ($1,$2,$3,'Entorno + módulos base',40,1,$4,4,$5),
              ($1,$2,$3,'Módulos clave',60,2,$6,5,$7)`,
      [pr[0].id, rr[0].id, ar[0].id, m1Estado, m1Estado === 'Released' ? 'mock-tx-' + i + 'a' : null, m2Estado, m2Estado === 'Released' ? 'mock-tx-' + i + 'b' : null],
    )
  }

  // 3) Reputación (asociada a proyectos para que cuenten projects_done)
  for (let i = 0; i < cid.length; i++) {
    await query(
      `insert into reputation_event (contributor_id, project_id, kind, points) values ($1,$2,'milestone_approved',$3)`,
      [cid[i], pid[i], baseScore[i]],
    )
  }

  // 4) Tesoro (12 entradas + 2 salidas = 14)
  for (let i = 0; i < 12; i++) {
    await query(
      `insert into treasury_ledger (direction, amount, asset, ref_type, project_id) values ('in',$1,'USDC','milestone',$2)`,
      [10 + (i % 4) * 5, pid[i]],
    )
  }
  await query(`insert into treasury_ledger (direction, amount, asset, ref_type) values ('out', 30, 'USDC', 'node_grant')`)
  await query(`insert into treasury_ledger (direction, amount, asset, ref_type) values ('out', 20, 'USDC', 'event_grant')`)

  // 5) Tokens de comunidad (14)
  for (let i = 0; i < 14; i++) {
    await query(`insert into token_grant (contributor_id, project_id, amount) values ($1,$2,$3)`, [cid[i], pid[i], 30 + (i % 5) * 10])
  }

  // 6) NFTs de trabajo (14, uno por contribuidor)
  for (let i = 0; i < 14; i++) {
    await query(
      `insert into work_nft (contributor_id, project_id, score, hash) values ($1,$2,$3,$4)
       on conflict (contributor_id, project_id) do nothing`,
      [cid[i], pid[i], baseScore[i], hash(`${wallets[i]}:${pid[i]}:${baseScore[i]}`)],
    )
  }

  // 7) Propuestas (14) + votos
  for (let i = 0; i < propuestas.length; i++) {
    const est = i % 4 === 0 ? 'Approved' : i % 5 === 0 ? 'Rejected' : 'Open'
    const { rows } = await query(
      `insert into proposal (titulo, descripcion, tipo, estado, created_by) values ($1,$2,$3,$4,$5) returning id`,
      [propuestas[i][0], 'Propuesta de la comunidad para hacer crecer el ecosistema.', propuestas[i][1], est, wallets[(i + 1) % 14]],
    )
    // 3 votos por propuesta
    for (let j = 0; j < 3; j++) {
      const k = (i + j) % 14
      await query(
        `insert into vote (proposal_id, contributor_id, choice, weight) values ($1,$2,$3,$4)
         on conflict (proposal_id, contributor_id) do nothing`,
        [rows[0].id, cid[k], j === 2 ? 'no' : 'yes', 1 + baseScore[k]],
      )
    }
  }

  // 8) Postulaciones (14) a proyectos públicos
  for (let i = 0; i < 14; i++) {
    await query(
      `insert into application (project_id, project_role_id, contributor_id, mensaje, estado) values ($1,$2,$3,$4,$5)
       on conflict (project_id, project_role_id, contributor_id) do nothing`,
      [pid[i], rid[i], cid[(i + 5) % 14], 'Tengo experiencia y quiero sumar al ecosistema.', i % 3 === 0 ? 'Accepted' : 'Pending'],
    )
  }

  // 9) Nodos (14) + 10) Eventos (14, algunos con reporte)
  for (let i = 0; i < 14; i++) {
    const { rows: nr } = await query(
      `insert into node (ciudad, pais, lead_pubkey) values ($1,$2,$3) returning id`,
      [ciudades[i][0], ciudades[i][1], wallets[i]],
    )
    const estadoEv = i % 3 === 0 ? 'Done' : 'Planned'
    const { rows: er } = await query(
      `insert into event (node_id, titulo, fecha, narrativa, estado) values ($1,$2,$3,$4,$5) returning id`,
      [nr[0].id, `Zelena Day ${ciudades[i][0]}`, `2026-07-${String(1 + (i % 27)).padStart(2, '0')}`, 'Encuentro de la comunidad Web3 y PYMEs logísticas.', estadoEv],
    )
    if (estadoEv === 'Done') {
      await query(
        `insert into event_report (event_id, asistentes, metricas, reputation_award) values ($1,$2,'Buena convocatoria',50)`,
        [er[0].id, 30 + i * 3],
      )
    }
  }

  console.log('[demo] ✅ listo — 14 contribuidores, 14 proyectos, propuestas, postulaciones, nodos, eventos, NFTs, tesoro y tokens.')
  await pool.end()
}

main().catch((e) => {
  console.error('[demo] error:', e.message)
  process.exit(1)
})
