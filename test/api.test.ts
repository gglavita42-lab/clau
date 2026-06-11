import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createApp } from '../src/app'
import { pool } from '../src/db/pool'
import { setSettlementProvider } from '../src/settlement/index'
import { MockProvider } from '../src/settlement/mock'

const PO = 'GPOTEST00000000000000000000000000000000000000000000000000'
const DEV = 'GDEVTEST0000000000000000000000000000000000000000000000000'
const OTRO = 'GOTRO0000000000000000000000000000000000000000000000000000'

const __dirname = dirname(fileURLToPath(import.meta.url))
const app = createApp()

const as = (pubkey?: string) => {
  const agent = request(app)
  return {
    post: (url: string, body: any = {}) =>
      pubkey
        ? agent.post(url).set('X-Wallet-Pubkey', pubkey).send(body)
        : agent.post(url).send(body),
    get: (url: string) =>
      pubkey ? agent.get(url).set('X-Wallet-Pubkey', pubkey) : agent.get(url),
  }
}

beforeAll(async () => {
  // SEGURIDAD: estos tests BORRAN tablas (truncate). Solo se permiten contra
  // una base LOCAL. Nunca contra Azure/harmony u otra base remota.
  const url = process.env.DATABASE_URL || ''
  const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(url)
  if (!isLocal) {
    throw new Error(
      `Tests bloqueados: DATABASE_URL no es local (${url.replace(/:[^:@/]*@/, ':***@')}). ` +
        'Estos tests truncan tablas; usa una base local para correrlos.',
    )
  }
  process.env.PO_WALLET_PUBKEYS = PO
  setSettlementProvider(new MockProvider())
  const schema = readFileSync(join(__dirname, '../src/db/schema.sql'), 'utf8')
  await pool.query(schema)
  await pool.query(
    `truncate vote, proposal, guardian, token_grant, treasury_ledger, work_nft,
              reputation_event, approval, milestone, assignment, project_role,
              project, contributor cascade`,
  )
})

afterAll(async () => {
  await pool.end()
})

describe('salud y permisos', () => {
  it('GET /api/health responde ok', async () => {
    const r = await as().get('/api/health')
    expect(r.status).toBe(200)
    expect(r.body.ok).toBe(true)
  })

  it('un no-PO no puede crear proyecto', async () => {
    const r = await as(DEV).post('/api/projects', { titulo: 'x' })
    expect(r.status).toBe(403)
  })

  it('sin wallet no puede crear contributor', async () => {
    const r = await as().post('/api/contributors', {})
    expect(r.status).toBe(401)
  })
})

describe('ciclo completo crear → asignar → financiar → entregar → aprobar → Released', () => {
  it('libera ambos milestones y cierra el proyecto', async () => {
    // 1) crear proyecto
    let r = await as(PO).post('/api/projects', { titulo: 'Implementación de Odoo', partner: 'Odoo' })
    expect(r.status).toBe(201)
    const projectId = r.body.id

    // 2) rol Dev
    r = await as(PO).post(`/api/projects/${projectId}/roles`, { nombre_rol: 'Dev' })
    expect(r.status).toBe(201)
    const roleId = r.body.id

    // 3) dos milestones
    r = await as(PO).post(`/api/projects/${projectId}/milestones`, {
      project_role_id: roleId,
      titulo: 'Entorno + módulos base',
      monto: 40,
      orden: 1,
    })
    const m1 = r.body.id
    r = await as(PO).post(`/api/projects/${projectId}/milestones`, {
      project_role_id: roleId,
      titulo: 'Módulos clave',
      monto: 60,
      orden: 2,
    })
    const m2 = r.body.id

    // 4) asignar contribuidor
    r = await as(PO).post(`/api/projects/${projectId}/assignments`, {
      project_role_id: roleId,
      wallet_pubkey: DEV,
      nombre: 'María',
    })
    expect(r.status).toBe(201)

    // 5) financiar escrow
    r = await as(PO).post(`/api/projects/${projectId}/fund`)
    expect(r.status).toBe(200)
    expect(r.body.escrow_ref).toBeTruthy()
    expect(r.body.total).toBe('100')

    // 6) el contribuidor entrega el milestone 1
    r = await as(DEV).post(`/api/milestones/${m1}/submit`)
    expect(r.status).toBe(200)
    expect(r.body.estado).toBe('Submitted')

    // alguien que no es responsable no puede entregar el 2
    r = await as(OTRO).post(`/api/milestones/${m2}/submit`)
    expect(r.status).toBe(403)

    // 7) el PO aprueba el milestone 1 → Released con tx
    r = await as(PO).post(`/api/milestones/${m1}/approve`)
    expect(r.status).toBe(200)
    expect(r.body.estado).toBe('Released')
    expect(r.body.tx_hash).toMatch(/^mock-tx-/)

    // un contribuidor no puede aprobar
    r = await as(DEV).post(`/api/milestones/${m2}/approve`)
    expect(r.status).toBe(403)

    // 8) entregar y aprobar el milestone 2
    await as(DEV).post(`/api/milestones/${m2}/submit`)
    r = await as(PO).post(`/api/milestones/${m2}/approve`)
    expect(r.body.estado).toBe('Released')

    // 9) proyecto cerrado y escrow financiado
    r = await as().get(`/api/projects/${projectId}`)
    expect(r.body.project.estado).toBe('Done')
    expect(r.body.escrow.funded).toBe(true)
    expect(r.body.escrow.milestones.every((m: any) => m.released)).toBe(true)
  })

  it('la reputacion se acumula al aprobar (calidad x consistencia)', async () => {
    const r = await as().get(`/api/reputation/${DEV}`)
    expect(r.status).toBe(200)
    expect(r.body.events.length).toBe(2)
    // m1: 40 x1.0 x1.00 = 40 ; m2: 60 x1.0 x1.02 = 61  => score 101
    expect(r.body.score).toBe(101)
    const lb = await as().get('/api/leaderboard')
    expect(lb.body.some((x: any) => x.wallet_pubkey === DEV)).toBe(true)
  })

  it('al cerrar el proyecto se mintea un NFT de trabajo (Pasaporte)', async () => {
    const r = await as().get(`/api/portfolio/${DEV}`)
    expect(r.status).toBe(200)
    expect(r.body.length).toBe(1) // 1 NFT por el proyecto cerrado
    const nft = r.body[0]
    expect(nft.partner).toBe('Odoo')
    expect(nft.score).toBe(101) // 40 + 61
    expect(nft.hash).toMatch(/^[a-f0-9]{64}$/) // sha256
  })

  it('el tesoro recibe el split y el contribuidor recibe token', async () => {
    // Proyecto Operativo (default) = 25%. m1=40 -> cut 10 ; m2=60 -> cut 15 => 25
    const t = await as().get('/api/treasury')
    expect(Number(t.body.balance)).toBe(25)
    // token del contribuidor = neto: 30 + 45 = 75
    const tk = await as().get(`/api/tokens/${DEV}`)
    expect(Number(tk.body.total)).toBe(75)
  })

  it('rechazar un milestone lo regresa a Pending', async () => {
    let r = await as(PO).post('/api/projects', { titulo: 'Proyecto rechazo' })
    const pid = r.body.id
    r = await as(PO).post(`/api/projects/${pid}/roles`, { nombre_rol: 'Dev' })
    const role = r.body.id
    r = await as(PO).post(`/api/projects/${pid}/milestones`, {
      project_role_id: role,
      titulo: 'M',
      monto: 10,
      orden: 1,
    })
    const mid = r.body.id
    await as(PO).post(`/api/projects/${pid}/assignments`, {
      project_role_id: role,
      wallet_pubkey: DEV,
    })
    await as(PO).post(`/api/projects/${pid}/fund`)
    await as(DEV).post(`/api/milestones/${mid}/submit`)

    r = await as(PO).post(`/api/milestones/${mid}/reject`, { comentario: 'faltó X' })
    expect(r.status).toBe(200)
    expect(r.body.estado).toBe('Pending')
  })
})

describe('gobernanza', () => {
  it('crea propuesta, vota ponderado por reputacion y se aprueba', async () => {
    let r = await as(DEV).post('/api/proposals', { titulo: 'Financiar evento local', tipo: 'general' })
    expect(r.status).toBe(201)
    const pid = r.body.id

    r = await as(DEV).post(`/api/proposals/${pid}/vote`, { choice: 'yes' })
    expect(r.status).toBe(200)
    expect(r.body.weight).toBe(102) // 1 voto base + 101 de reputación

    r = await as(PO).post(`/api/proposals/${pid}/execute`)
    expect(r.body.estado).toBe('Approved')
  })

  it('sin reputacion no se puede crear propuesta', async () => {
    const r = await as(OTRO).post('/api/proposals', { titulo: 'x' })
    expect(r.status).toBe(403)
  })
})

describe('agora (marketplace + aplicacion)', () => {
  it('postular a un proyecto abierto y aceptar crea la asignacion', async () => {
    let r = await as(PO).post('/api/projects', { titulo: 'Proyecto abierto' })
    const pid = r.body.id
    await as(PO).post(`/api/projects/${pid}/publish`)
    r = await as(PO).post(`/api/projects/${pid}/roles`, { nombre_rol: 'Dev' })
    const role = r.body.id

    r = await as().get('/api/projects?open=true')
    expect(r.body.some((p: any) => p.id === pid)).toBe(true)

    r = await as(OTRO).post(`/api/projects/${pid}/apply`, { project_role_id: role, mensaje: 'quiero ayudar' })
    expect(r.status).toBe(201)

    r = await as(PO).get(`/api/projects/${pid}/applications`)
    expect(r.body.length).toBe(1)
    const appId = r.body[0].id

    r = await as(PO).post(`/api/applications/${appId}/accept`)
    expect(r.status).toBe(200)
    expect(r.body.assignment).toBeTruthy()
  })
})

describe('nodos + eventos globales', () => {
  it('registra nodo, crea evento y el reporte premia reputacion al lider', async () => {
    let r = await as(DEV).post('/api/nodes', { ciudad: 'Buenos Aires', pais: 'AR' })
    expect(r.status).toBe(201)
    const nodeId = r.body.id

    r = await as(DEV).post(`/api/nodes/${nodeId}/events`, { titulo: 'Zelena Day BA', fecha: '2026-07-01' })
    expect(r.status).toBe(201)
    const eventId = r.body.id

    const before = Number((await as().get(`/api/reputation/${DEV}`)).body.score)
    r = await as(PO).post(`/api/events/${eventId}/report`, { asistentes: 40, reputation_award: 50 })
    expect(r.status).toBe(200)
    const after = Number((await as().get(`/api/reputation/${DEV}`)).body.score)
    expect(after).toBe(before + 50)
  })
})
