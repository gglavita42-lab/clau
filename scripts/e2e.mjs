// Smoke test end-to-end por HTTP (simula la consola PO + Mi trabajo).
const BASE = 'http://localhost:3001/api'
const PO = 'GPOTEST00000000000000000000000000000000000000000000000000'
const DEV = 'GDEVTEST0000000000000000000000000000000000000000000000000'

async function call(method, path, body, pubkey) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(pubkey ? { 'X-Wallet-Pubkey': pubkey } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data?.error || ''}`)
  return data
}

const log = (s) => console.log('  ' + s)

const proj = await call('POST', '/projects', { titulo: 'E2E Odoo', partner: 'Odoo' }, PO)
log(`proyecto creado: ${proj.id} (${proj.estado})`)

const mine = await call('GET', '/projects?mine=true', null, PO)
log(`mine=true devuelve ${mine.length} proyecto(s)`)

const role = await call('POST', `/projects/${proj.id}/roles`, { nombre_rol: 'Dev' }, PO)
const m1 = await call('POST', `/projects/${proj.id}/milestones`, { project_role_id: role.id, titulo: 'Entorno', monto: 40, orden: 1 }, PO)
const m2 = await call('POST', `/projects/${proj.id}/milestones`, { project_role_id: role.id, titulo: 'Módulos', monto: 60, orden: 2 }, PO)
log(`rol + 2 milestones (40, 60)`)

await call('POST', `/projects/${proj.id}/assignments`, { project_role_id: role.id, wallet_pubkey: DEV, nombre: 'María' }, PO)
log('asignado María (Dev)')

const fund = await call('POST', `/projects/${proj.id}/fund`, {}, PO)
log(`financiado: escrow ${fund.escrow_ref.slice(0, 18)}… total ${fund.total}`)

const sub = await call('POST', `/milestones/${m1.id}/submit`, {}, DEV)
log(`María entrega m1 -> ${sub.estado}`)

const appr = await call('POST', `/milestones/${m1.id}/approve`, {}, PO)
log(`PO aprueba m1 -> ${appr.estado} (tx ${appr.tx_hash.slice(0, 16)}…)`)

await call('POST', `/milestones/${m2.id}/submit`, {}, DEV)
const appr2 = await call('POST', `/milestones/${m2.id}/approve`, {}, PO)
log(`m2 -> ${appr2.estado}`)

const detail = await call('GET', `/projects/${proj.id}`, null, PO)
log(`proyecto final: estado=${detail.project.estado}, escrow.funded=${detail.escrow?.funded}, milestones pagados=${detail.milestones.filter((m) => m.estado === 'Released').length}/${detail.milestones.length}`)

console.log('\n✅ E2E OK: crear → asignar → financiar → entregar → aprobar → Pagado')
