import { Router } from 'express'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { query } from './db/pool'
import { requireWallet, requirePO } from './auth'
import { getSettlementProvider } from './settlement/index'

export const api = Router()

// ---------- helpers ----------
const ok = (res: any, data: any, status = 200) => res.status(status).json(data)
const fail = (res: any, status: number, error: string) => res.status(status).json({ error })

async function logApproval(
  milestoneId: string,
  actor: string,
  accion: string,
  comentario?: string,
) {
  await query(
    'insert into approval (milestone_id, actor_pubkey, accion, comentario) values ($1,$2,$3,$4)',
    [milestoneId, actor, accion, comentario ?? null],
  )
}

async function upsertContributor(wallet: string, nombre?: string) {
  const { rows } = await query(
    `insert into contributor (wallet_pubkey, nombre) values ($1,$2)
     on conflict (wallet_pubkey) do update set nombre = coalesce(excluded.nombre, contributor.nombre)
     returning *`,
    [wallet, nombre ?? null],
  )
  return rows[0]
}

// ----- Fase A: reputación -----
const QUALITY_MULT: Record<number, number> = { 1: 0.8, 2: 0.9, 3: 1.0, 4: 1.15, 5: 1.3 }

// Calcula y registra los puntos de reputación al aprobar un milestone.
// points = monto × calidad × consistencia(streak).
async function recordReputation(milestone: any, quality?: number) {
  const { rows } = await query(
    `select c.id as contributor_id from milestone m
       join assignment a on a.id = m.assignment_id
       join contributor c on c.id = a.contributor_id
      where m.id = $1`,
    [milestone.id],
  )
  const contributorId = rows[0]?.contributor_id
  if (!contributorId) return null

  const { rows: lr } = await query(
    `select max(ap.created_at) as last_reject
       from approval ap
       join milestone m on m.id = ap.milestone_id
       join assignment a on a.id = m.assignment_id
      where a.contributor_id = $1 and ap.accion = 'reject'`,
    [contributorId],
  )
  const lastReject = lr[0]?.last_reject ?? null

  const { rows: sc } = await query(
    `select count(*)::int as n from reputation_event
      where contributor_id = $1 and ($2::timestamptz is null or created_at > $2)`,
    [contributorId, lastReject],
  )
  const streak = sc[0].n

  const qMult = QUALITY_MULT[quality ?? 3] ?? 1.0
  const cMult = 1 + Math.min(streak, 10) * 0.02
  const points = Math.round(Number(milestone.monto) * qMult * cMult)

  await query(
    `insert into reputation_event (contributor_id, project_id, milestone_id, kind, points)
     values ($1, $2, $3, 'milestone_approved', $4)`,
    [contributorId, milestone.project_id, milestone.id, points],
  )
  return { points, streak, quality: quality ?? 3 }
}

// ----- Fase B: tesoro + token de comunidad -----
const TREASURY_PCT: Record<string, number> = { Operativo: 0.25, Ecosistema: 0.2, Comunitario: 0.15 }
const round7 = (n: number) => Math.round(n * 1e7) / 1e7

// Al liberar un milestone: % al tesoro (por tipo) + token de comunidad al contribuidor.
async function recordEconomics(milestone: any) {
  const pct = TREASURY_PCT[milestone.tipo] ?? 0.25
  const monto = Number(milestone.monto)
  const cut = round7(monto * pct)
  const net = round7(monto - cut)

  await query(
    `insert into treasury_ledger (direction, amount, asset, ref_type, ref_id, project_id)
     values ('in', $1, 'USDC', 'milestone', $2, $3)`,
    [cut, milestone.id, milestone.project_id],
  )

  const { rows } = await query(
    `select c.id as contributor_id from milestone m
       join assignment a on a.id = m.assignment_id
       join contributor c on c.id = a.contributor_id
      where m.id = $1`,
    [milestone.id],
  )
  const contributorId = rows[0]?.contributor_id
  if (contributorId) {
    await query(
      `insert into token_grant (contributor_id, project_id, amount) values ($1, $2, $3)`,
      [contributorId, milestone.project_id, net],
    )
  }
  return { treasuryCut: String(cut), netReward: String(net), pct }
}

// ----- Fase C: NFTs de trabajo (Pasaporte) -----
// Al cerrarse un proyecto, mintea 1 NFT por contribuidor con su score del proyecto.
async function mintProjectNFTs(projectId: string) {
  const { rows: contribs } = await query(
    `select re.contributor_id, c.wallet_pubkey, sum(re.points)::int as score
       from reputation_event re
       join contributor c on c.id = re.contributor_id
      where re.project_id = $1
      group by re.contributor_id, c.wallet_pubkey`,
    [projectId],
  )
  for (const row of contribs) {
    const hash = createHash('sha256')
      .update(`${row.wallet_pubkey}:${projectId}:${row.score}`)
      .digest('hex')
    await query(
      `insert into work_nft (contributor_id, project_id, score, hash)
       values ($1, $2, $3, $4)
       on conflict (contributor_id, project_id) do nothing`,
      [row.contributor_id, projectId, row.score, hash],
    )
  }
}

// =====================================================================
// PÚBLICO
// =====================================================================
api.get('/health', (_req, res) => ok(res, { ok: true }))

// ----- Reputación (público) -----
api.get('/leaderboard', async (_req, res) => {
  const { rows } = await query(
    `select wallet_pubkey, nombre, score, projects_done
       from contributor_score where score > 0
      order by score desc limit 50`,
  )
  return ok(res, rows)
})

api.get('/treasury', async (_req, res) => {
  const { rows: bal } = await query(
    `select coalesce(sum(case when direction = 'in' then amount else -amount end), 0) as balance
       from treasury_ledger`,
  )
  const { rows: mv } = await query(
    `select t.direction, t.amount, t.asset, t.ref_type, t.created_at, p.titulo as project, p.tipo
       from treasury_ledger t left join project p on p.id = t.project_id
      order by t.created_at desc limit 100`,
  )
  return ok(res, { balance: String(bal[0].balance), movements: mv })
})

api.get('/tokens/:pubkey', async (req, res) => {
  const { rows } = await query(
    `select coalesce(sum(g.amount), 0) as total, count(*)::int as grants
       from token_grant g join contributor c on c.id = g.contributor_id
      where c.wallet_pubkey = $1`,
    [req.params.pubkey],
  )
  return ok(res, { pubkey: req.params.pubkey, total: String(rows[0].total), grants: rows[0].grants })
})

api.get('/portfolio/:pubkey', async (req, res) => {
  const { rows } = await query(
    `select w.score, w.hash, w.tx_hash, w.created_at,
            p.titulo as project, p.partner, p.area
       from work_nft w
       join contributor c on c.id = w.contributor_id
       left join project p on p.id = w.project_id
      where c.wallet_pubkey = $1
      order by w.created_at desc`,
    [req.params.pubkey],
  )
  return ok(res, rows)
})

api.get('/reputation/:pubkey', async (req, res) => {
  const { rows: s } = await query(
    `select wallet_pubkey, nombre, score, projects_done, last_updated
       from contributor_score where wallet_pubkey = $1`,
    [req.params.pubkey],
  )
  const score = s[0] || { wallet_pubkey: req.params.pubkey, score: 0, projects_done: 0 }
  const { rows: events } = await query(
    `select re.points, re.kind, re.created_at, m.titulo as milestone, p.titulo as project
       from reputation_event re
       join contributor c on c.id = re.contributor_id
       left join milestone m on m.id = re.milestone_id
       left join project p on p.id = re.project_id
      where c.wallet_pubkey = $1
      order by re.created_at desc limit 50`,
    [req.params.pubkey],
  )
  return ok(res, { ...score, events })
})

api.get('/projects', async (req, res) => {
  if (req.query.public === 'true') {
    const { rows } = await query(
      `select id, titulo, descripcion, area, partner, presupuesto_total, estado
         from project where es_publico = true order by created_at desc`,
    )
    return ok(res, rows)
  }
  // ?open=true -> proyectos públicos con sus roles (para postularse)
  if (req.query.open === 'true') {
    const { rows } = await query(
      `select p.id, p.titulo, p.descripcion, p.area, p.partner, p.tipo, p.estado,
              coalesce(json_agg(json_build_object('id', pr.id, 'nombre_rol', pr.nombre_rol))
                       filter (where pr.id is not null), '[]') as roles
         from project p
         left join project_role pr on pr.project_id = p.id
        where p.es_publico = true
        group by p.id
        order by p.created_at desc`,
    )
    return ok(res, rows)
  }
  // ?mine=true -> proyectos creados por el PO (incluye borradores)
  if (req.query.mine === 'true') {
    if (!req.pubkey) return fail(res, 401, 'Conecta tu wallet para continuar.')
    if (!req.isPO) return fail(res, 403, 'Solo el Product Owner.')
    const { rows } = await query(
      `select id, titulo, descripcion, area, partner, presupuesto_total, estado, es_publico, escrow_ref
         from project where created_by = $1 order by created_at desc`,
      [req.pubkey],
    )
    return ok(res, rows)
  }
  return fail(res, 400, 'Usa ?public=true o ?mine=true')
})

// =====================================================================
// CONTRIBUTOR o PO (wallet conectada)
// =====================================================================
api.post('/contributors', requireWallet, async (req, res) => {
  const schema = z.object({ nombre: z.string().optional() })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos inválidos')
  const c = await upsertContributor(req.pubkey!, body.data.nombre)
  return ok(res, c)
})

api.get('/me', requireWallet, async (req, res) => {
  const { rows } = await query('select * from contributor where wallet_pubkey = $1', [req.pubkey])
  return ok(res, { pubkey: req.pubkey, isPO: req.isPO, contributor: rows[0] ?? null })
})

api.get('/me/assignments', requireWallet, async (req, res) => {
  const { rows } = await query(
    `select p.id as project_id, p.titulo, p.partner, p.estado as project_estado,
            pr.nombre_rol,
            m.id as milestone_id, m.titulo as milestone_titulo, m.entregable,
            m.criterio_aceptacion, m.monto, m.orden, m.estado, m.tx_hash
       from contributor c
       join assignment a   on a.contributor_id = c.id and a.estado = 'Active'
       join project p      on p.id = a.project_id
       join project_role pr on pr.id = a.project_role_id
       left join milestone m on m.assignment_id = a.id
      where c.wallet_pubkey = $1
      order by p.created_at desc, m.orden asc`,
    [req.pubkey],
  )
  return ok(res, rows)
})

api.post('/milestones/:id/submit', requireWallet, async (req, res) => {
  const { rows } = await query(
    `select m.*, c.wallet_pubkey as responsable
       from milestone m
       left join assignment a on a.id = m.assignment_id
       left join contributor c on c.id = a.contributor_id
      where m.id = $1`,
    [req.params.id],
  )
  const m = rows[0]
  if (!m) return fail(res, 404, 'Milestone no encontrado')
  if (m.responsable !== req.pubkey) return fail(res, 403, 'No eres el responsable de este milestone.')
  if (m.estado !== 'Pending') return fail(res, 409, `No se puede entregar desde estado ${m.estado}.`)

  const { rows: upd } = await query(
    `update milestone set estado = 'Submitted' where id = $1 returning *`,
    [req.params.id],
  )
  await logApproval(m.id, req.pubkey!, 'submit')
  return ok(res, upd[0])
})

// =====================================================================
// SOLO PO
// =====================================================================
api.post('/projects', requirePO, async (req, res) => {
  const schema = z.object({
    titulo: z.string().min(1),
    descripcion: z.string().optional(),
    area: z.string().optional(),
    partner: z.string().optional(),
    presupuesto_total: z.union([z.number(), z.string()]).optional(),
  })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Faltan datos del proyecto (título requerido).')
  const d = body.data
  const { rows } = await query(
    `insert into project (titulo, descripcion, area, partner, presupuesto_total, created_by)
     values ($1,$2,$3,$4,$5,$6) returning *`,
    [d.titulo, d.descripcion ?? null, d.area ?? null, d.partner ?? null, d.presupuesto_total ?? 0, req.pubkey],
  )
  return ok(res, rows[0], 201)
})

api.post('/projects/:id/roles', requirePO, async (req, res) => {
  const schema = z.object({ nombre_rol: z.string().min(1) })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'nombre_rol requerido')
  const { rows } = await query(
    `insert into project_role (project_id, nombre_rol) values ($1,$2) returning *`,
    [req.params.id, body.data.nombre_rol],
  )
  return ok(res, rows[0], 201)
})

api.post('/projects/:id/milestones', requirePO, async (req, res) => {
  const schema = z.object({
    project_role_id: z.string().uuid(),
    titulo: z.string().min(1),
    entregable: z.string().optional(),
    criterio_aceptacion: z.string().optional(),
    monto: z.union([z.number(), z.string()]),
    orden: z.number().int().optional(),
  })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos del milestone inválidos.')
  const d = body.data
  const { rows } = await query(
    `insert into milestone (project_id, project_role_id, titulo, entregable, criterio_aceptacion, monto, orden)
     values ($1,$2,$3,$4,$5,$6,$7) returning *`,
    [
      req.params.id,
      d.project_role_id,
      d.titulo,
      d.entregable ?? null,
      d.criterio_aceptacion ?? null,
      d.monto,
      d.orden ?? 0,
    ],
  )
  return ok(res, rows[0], 201)
})

api.post('/projects/:id/assignments', requirePO, async (req, res) => {
  const schema = z.object({
    project_role_id: z.string().uuid(),
    wallet_pubkey: z.string().min(1),
    nombre: z.string().optional(),
  })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos de asignación inválidos.')
  const d = body.data

  const contributor = await upsertContributor(d.wallet_pubkey, d.nombre)

  const { rows } = await query(
    `insert into assignment (project_id, project_role_id, contributor_id)
     values ($1,$2,$3) returning *`,
    [req.params.id, d.project_role_id, contributor.id],
  )
  const assignment = rows[0]

  // El responsable queda ligado a los milestones de ese rol.
  await query(
    `update milestone set assignment_id = $1
      where project_id = $2 and project_role_id = $3`,
    [assignment.id, req.params.id, d.project_role_id],
  )

  return ok(res, { assignment, contributor }, 201)
})

api.post('/projects/:id/publish', requirePO, async (req, res) => {
  const { rows } = await query(
    `update project set es_publico = true, estado = 'Published' where id = $1 returning *`,
    [req.params.id],
  )
  if (!rows[0]) return fail(res, 404, 'Proyecto no encontrado')
  return ok(res, rows[0])
})

api.post('/projects/:id/fund', requirePO, async (req, res) => {
  const projectId = req.params.id
  const { rows: project } = await query('select * from project where id = $1', [projectId])
  if (!project[0]) return fail(res, 404, 'Proyecto no encontrado')
  if (project[0].escrow_ref) return fail(res, 409, 'El proyecto ya está financiado.')

  const { rows: milestones } = await query(
    `select id, titulo, monto, orden from milestone
      where project_id = $1 and monto > 0 order by orden asc`,
    [projectId],
  )
  if (milestones.length === 0) return fail(res, 400, 'Agrega milestones con monto antes de financiar.')

  const provider = getSettlementProvider()
  const inputs = milestones.map((m) => ({
    id: m.id,
    monto: String(m.monto),
    titulo: m.titulo,
    orden: m.orden,
  }))

  const { escrowId, milestoneIndex } = await provider.createEscrow(projectId, inputs)
  const total = milestones.reduce((acc, m) => acc + Number(m.monto), 0)
  await provider.fund({ escrowId }, String(total))

  await query(
    `update project set escrow_ref = $1, estado = 'InProgress' where id = $2`,
    [escrowId, projectId],
  )

  for (const m of milestones) {
    await query('update milestone set escrow_index = $1 where id = $2', [milestoneIndex[m.id], m.id])
    await logApproval(m.id, req.pubkey!, 'fund', `escrow ${escrowId}`)
  }

  return ok(res, { escrow_ref: escrowId, total: String(total), milestones: milestones.length })
})

api.post('/milestones/:id/approve', requirePO, async (req, res) => {
  const qSchema = z.object({ quality: z.number().int().min(1).max(5).optional() })
  const qBody = qSchema.safeParse(req.body)
  const quality = qBody.success ? qBody.data.quality : undefined

  const { rows } = await query(
    `select m.*, p.escrow_ref, p.id as project_id, p.tipo
       from milestone m join project p on p.id = m.project_id
      where m.id = $1`,
    [req.params.id],
  )
  const m = rows[0]
  if (!m) return fail(res, 404, 'Milestone no encontrado')
  if (m.estado !== 'Submitted') return fail(res, 409, `Solo se aprueba un milestone entregado (estado actual: ${m.estado}).`)
  if (!m.escrow_ref) return fail(res, 409, 'El proyecto no tiene escrow. Financia primero.')
  if (m.escrow_index === null || m.escrow_index === undefined)
    return fail(res, 409, 'El milestone no tiene índice de escrow.')

  const provider = getSettlementProvider()
  const { txHash } = await provider.approveAndRelease({ escrowId: m.escrow_ref }, m.escrow_index)

  const { rows: upd } = await query(
    `update milestone set estado = 'Released', tx_hash = $1, quality = $2 where id = $3 returning *`,
    [txHash, quality ?? null, m.id],
  )
  await logApproval(m.id, req.pubkey!, 'approve', quality ? `calidad ${quality}` : undefined)
  await logApproval(m.id, req.pubkey!, 'release', `tx ${txHash}`)

  // Reputación: registra puntos para el contribuidor responsable.
  const rep = await recordReputation(m, quality)
  // Economía: split al tesoro (por tipo) + emisión de token de comunidad.
  const eco = await recordEconomics(m)

  // ¿Todos los milestones liberados? -> proyecto Done.
  const { rows: pending } = await query(
    `select count(*)::int as n from milestone where project_id = $1 and estado <> 'Released'`,
    [m.project_id],
  )
  if (pending[0].n === 0) {
    await query(`update project set estado = 'Done' where id = $1`, [m.project_id])
    // Proyecto cerrado -> mint de NFTs de trabajo (Pasaporte)
    await mintProjectNFTs(m.project_id)
  }

  return ok(res, { ...upd[0], reputation: rep, economics: eco })
})

api.post('/milestones/:id/reject', requirePO, async (req, res) => {
  const schema = z.object({ comentario: z.string().optional() })
  const body = schema.safeParse(req.body)
  const { rows } = await query('select * from milestone where id = $1', [req.params.id])
  const m = rows[0]
  if (!m) return fail(res, 404, 'Milestone no encontrado')
  if (m.estado !== 'Submitted') return fail(res, 409, `Solo se rechaza un milestone entregado (estado actual: ${m.estado}).`)

  const { rows: upd } = await query(
    `update milestone set estado = 'Pending' where id = $1 returning *`,
    [req.params.id],
  )
  await logApproval(m.id, req.pubkey!, 'reject', body.success ? body.data.comentario : undefined)
  return ok(res, upd[0])
})

api.get('/projects/:id', async (req, res) => {
  const id = req.params.id
  const { rows: projects } = await query('select * from project where id = $1', [id])
  const project = projects[0]
  if (!project) return fail(res, 404, 'Proyecto no encontrado')

  const { rows: roles } = await query('select * from project_role where project_id = $1', [id])
  const { rows: milestones } = await query(
    'select * from milestone where project_id = $1 order by orden asc',
    [id],
  )
  const { rows: assignments } = await query(
    `select a.*, c.wallet_pubkey, c.nombre
       from assignment a join contributor c on c.id = a.contributor_id
      where a.project_id = $1`,
    [id],
  )

  let escrow = null
  if (project.escrow_ref) {
    try {
      escrow = await getSettlementProvider().getStatus({ escrowId: project.escrow_ref })
    } catch {
      escrow = null
    }
  }

  return ok(res, { project, roles, milestones, assignments, escrow })
})

// =====================================================================
// FASE F: NODOS + EVENTOS GLOBALES (modelo PizzaDAO)
// =====================================================================
api.get('/nodes', async (_req, res) => {
  const { rows } = await query(
    `select n.*, (select count(*)::int from event e where e.node_id = n.id) as events
       from node n order by n.created_at desc`,
  )
  return ok(res, rows)
})

api.post('/nodes', requireWallet, async (req, res) => {
  const schema = z.object({ ciudad: z.string().min(1), pais: z.string().optional() })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos del nodo inválidos (ciudad requerida).')
  await upsertContributor(req.pubkey!)
  const { rows } = await query(
    `insert into node (ciudad, pais, lead_pubkey) values ($1,$2,$3) returning *`,
    [body.data.ciudad, body.data.pais ?? null, req.pubkey],
  )
  return ok(res, rows[0], 201)
})

api.post('/nodes/:id/events', requireWallet, async (req, res) => {
  const schema = z.object({ titulo: z.string().min(1), fecha: z.string().optional(), narrativa: z.string().optional() })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos del evento inválidos.')
  const { rows: nr } = await query('select * from node where id = $1', [req.params.id])
  const node = nr[0]
  if (!node) return fail(res, 404, 'Nodo no encontrado')
  if (node.lead_pubkey !== req.pubkey && !req.isPO)
    return fail(res, 403, 'Solo el líder del nodo (o el PO) puede crear eventos.')
  const { rows } = await query(
    `insert into event (node_id, titulo, fecha, narrativa) values ($1,$2,$3,$4) returning *`,
    [req.params.id, body.data.titulo, body.data.fecha ?? null, body.data.narrativa ?? null],
  )
  return ok(res, rows[0], 201)
})

api.get('/events', async (_req, res) => {
  const { rows } = await query(
    `select e.*, n.ciudad, n.pais
       from event e join node n on n.id = e.node_id
      order by e.fecha desc nulls last, e.created_at desc`,
  )
  return ok(res, rows)
})

// Reporte post-evento (PO): registra métricas y premia reputación al líder del nodo.
api.post('/events/:id/report', requirePO, async (req, res) => {
  const schema = z.object({
    asistentes: z.number().int().optional(),
    metricas: z.string().optional(),
    reputation_award: z.number().int().optional(),
  })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos del reporte inválidos.')
  const { rows: er } = await query(
    `select e.*, n.lead_pubkey from event e join node n on n.id = e.node_id where e.id = $1`,
    [req.params.id],
  )
  const ev = er[0]
  if (!ev) return fail(res, 404, 'Evento no encontrado')

  const award = body.data.reputation_award ?? 50
  await query(
    `insert into event_report (event_id, asistentes, metricas, reputation_award)
     values ($1,$2,$3,$4)`,
    [ev.id, body.data.asistentes ?? 0, body.data.metricas ?? null, award],
  )
  await query(`update event set estado = 'Done' where id = $1`, [ev.id])

  // Premia reputación al líder del nodo
  const lead = await upsertContributor(ev.lead_pubkey)
  await query(
    `insert into reputation_event (contributor_id, kind, points) values ($1, 'event', $2)`,
    [lead.id, award],
  )
  return ok(res, { event_id: ev.id, award })
})

// =====================================================================
// FASE E: ÁGORA (marketplace abierto + aplicación)
// =====================================================================
api.post('/projects/:id/apply', requireWallet, async (req, res) => {
  const schema = z.object({
    project_role_id: z.string().uuid(),
    mensaje: z.string().optional(),
    nombre: z.string().optional(),
    discord: z.string().optional(),
  })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos de la postulación inválidos.')
  const c = await upsertContributor(req.pubkey!, body.data.nombre)
  if (body.data.discord) {
    await query('update contributor set discord_handle = $1 where id = $2', [body.data.discord, c.id])
  }
  const { rows } = await query(
    `insert into application (project_id, project_role_id, contributor_id, mensaje)
     values ($1,$2,$3,$4)
     on conflict (project_id, project_role_id, contributor_id)
     do update set mensaje = excluded.mensaje, estado = 'Pending', created_at = now()
     returning *`,
    [req.params.id, body.data.project_role_id, c.id, body.data.mensaje ?? null],
  )
  return ok(res, rows[0], 201)
})

api.get('/projects/:id/applications', requirePO, async (req, res) => {
  const { rows } = await query(
    `select a.id, a.mensaje, a.estado, a.created_at,
            pr.nombre_rol, c.wallet_pubkey, c.nombre, c.discord_handle,
            coalesce(cs.score, 0) as score
       from application a
       join project_role pr on pr.id = a.project_role_id
       join contributor c on c.id = a.contributor_id
       left join contributor_score cs on cs.contributor_id = c.id
      where a.project_id = $1
      order by a.created_at desc`,
    [req.params.id],
  )
  return ok(res, rows)
})

api.post('/applications/:id/accept', requirePO, async (req, res) => {
  const { rows: ar } = await query('select * from application where id = $1', [req.params.id])
  const app = ar[0]
  if (!app) return fail(res, 404, 'Postulación no encontrada')

  const { rows: asg } = await query(
    `insert into assignment (project_id, project_role_id, contributor_id) values ($1,$2,$3) returning *`,
    [app.project_id, app.project_role_id, app.contributor_id],
  )
  await query(
    `update milestone set assignment_id = $1 where project_id = $2 and project_role_id = $3`,
    [asg[0].id, app.project_id, app.project_role_id],
  )
  await query(`update application set estado = 'Accepted' where id = $1`, [app.id])
  return ok(res, { assignment: asg[0] })
})

// =====================================================================
// FASE D: GOBERNANZA
// =====================================================================
const BIG_TIPOS = new Set(['treasury', 'governance'])
const thresholdFor = (tipo: string) => (BIG_TIPOS.has(tipo) ? 0.66 : 0.5)

async function getScore(pubkey: string) {
  const { rows } = await query('select score from contributor_score where wallet_pubkey = $1', [pubkey])
  return Number(rows[0]?.score ?? 0)
}
// Peso de voto = 1 voto base + reputación (no tokens).
const voteWeight = (score: number) => 1 + score

async function totalVotingWeight() {
  const { rows } = await query('select count(*)::int as c, coalesce(sum(score),0)::int as s from contributor_score')
  return Number(rows[0].c) + Number(rows[0].s)
}

async function proposalTally(id: string) {
  const { rows } = await query(
    `select choice, coalesce(sum(weight),0)::int as w, count(*)::int as n
       from vote where proposal_id = $1 group by choice`,
    [id],
  )
  let yes = 0, no = 0, voters = 0
  for (const r of rows) {
    if (r.choice === 'yes') yes = r.w
    else no = r.w
    voters += r.n
  }
  return { yes, no, voters }
}

async function evaluateProposal(tipo: string, id: string) {
  const tally = await proposalTally(id)
  const total = await totalVotingWeight()
  const participated = tally.yes + tally.no
  const quorumMet = total > 0 ? participated >= 0.2 * total : false
  const ratio = participated > 0 ? tally.yes / participated : 0
  const approved = quorumMet && ratio >= thresholdFor(tipo)
  return { tally, total, quorumMet, ratio, threshold: thresholdFor(tipo), approved }
}

// Crear propuesta: requiere T1 (reputación ≥ 100) o ser PO.
api.post('/proposals', requireWallet, async (req, res) => {
  const schema = z.object({
    titulo: z.string().min(1),
    descripcion: z.string().optional(),
    tipo: z.enum(['general', 'project', 'treasury', 'governance']).optional(),
  })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Datos de la propuesta inválidos.')
  const score = await getScore(req.pubkey!)
  if (score < 100 && !req.isPO) return fail(res, 403, 'Necesitas reputación T1 (100+) para crear propuestas.')
  const { rows } = await query(
    `insert into proposal (titulo, descripcion, tipo, created_by) values ($1,$2,$3,$4) returning *`,
    [body.data.titulo, body.data.descripcion ?? null, body.data.tipo ?? 'general', req.pubkey],
  )
  return ok(res, rows[0], 201)
})

api.get('/proposals', async (_req, res) => {
  const { rows } = await query('select * from proposal order by created_at desc')
  const out = []
  for (const p of rows) {
    const ev = await evaluateProposal(p.tipo, p.id)
    out.push({ ...p, tally: ev.tally, quorumMet: ev.quorumMet, threshold: ev.threshold })
  }
  return ok(res, out)
})

api.get('/proposals/:id', async (req, res) => {
  const { rows } = await query('select * from proposal where id = $1', [req.params.id])
  const p = rows[0]
  if (!p) return fail(res, 404, 'Propuesta no encontrada')
  const ev = await evaluateProposal(p.tipo, p.id)
  let myVote = null
  if (req.pubkey) {
    const { rows: mv } = await query(
      `select v.choice, v.weight from vote v
         join contributor c on c.id = v.contributor_id
        where v.proposal_id = $1 and c.wallet_pubkey = $2`,
      [p.id, req.pubkey],
    )
    myVote = mv[0] ?? null
  }
  return ok(res, { ...p, ...ev, myVote })
})

api.post('/proposals/:id/vote', requireWallet, async (req, res) => {
  const schema = z.object({ choice: z.enum(['yes', 'no']) })
  const body = schema.safeParse(req.body)
  if (!body.success) return fail(res, 400, 'Voto inválido (yes|no).')
  const { rows: pr } = await query('select * from proposal where id = $1', [req.params.id])
  const p = pr[0]
  if (!p) return fail(res, 404, 'Propuesta no encontrada')
  if (p.estado !== 'Open') return fail(res, 409, `La propuesta está ${p.estado}.`)

  const contributor = await upsertContributor(req.pubkey!)
  const weight = voteWeight(await getScore(req.pubkey!))
  await query(
    `insert into vote (proposal_id, contributor_id, choice, weight) values ($1,$2,$3,$4)
     on conflict (proposal_id, contributor_id)
     do update set choice = excluded.choice, weight = excluded.weight, created_at = now()`,
    [p.id, contributor.id, body.data.choice, weight],
  )
  const ev = await evaluateProposal(p.tipo, p.id)
  return ok(res, { ...ev, weight })
})

// Cerrar votación (PO/founder) — aplica quórum + umbral.
api.post('/proposals/:id/execute', requirePO, async (req, res) => {
  const { rows } = await query('select * from proposal where id = $1', [req.params.id])
  const p = rows[0]
  if (!p) return fail(res, 404, 'Propuesta no encontrada')
  if (p.estado !== 'Open') return fail(res, 409, `La propuesta ya está ${p.estado}.`)
  const ev = await evaluateProposal(p.tipo, p.id)
  const estado = ev.approved ? 'Approved' : 'Rejected'
  const { rows: upd } = await query('update proposal set estado = $1 where id = $2 returning *', [estado, p.id])
  return ok(res, { ...upd[0], ...ev })
})

// Veto fundacional (PO) durante la fase de validación.
api.post('/proposals/:id/veto', requirePO, async (req, res) => {
  const { rows } = await query(
    `update proposal set estado = 'Vetoed' where id = $1 and estado = 'Open' returning *`,
    [req.params.id],
  )
  if (!rows[0]) return fail(res, 409, 'No se pudo vetar (no existe o no está abierta).')
  return ok(res, rows[0])
})
