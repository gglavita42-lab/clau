-- ZELENA dApp MVP v0.1 — esquema PostgreSQL
-- gen_random_uuid() viene de pgcrypto (o del core en PG13+). Aseguramos la extensión.
create extension if not exists pgcrypto;

create table if not exists contributor (
  id             uuid primary key default gen_random_uuid(),
  wallet_pubkey  text unique not null,
  nombre         text,
  especialidades text[],
  created_at     timestamptz default now()
);

create table if not exists project (
  id                uuid primary key default gen_random_uuid(),
  titulo            text not null,
  descripcion       text,
  area              text,
  partner           text,
  presupuesto_total numeric(20,7) default 0,
  estado            text not null default 'Draft',  -- Draft|Published|InProgress|Done|Archived
  es_publico        boolean default false,
  escrow_ref        text,
  created_by        text not null,                  -- pubkey del PO
  created_at        timestamptz default now()
);

create table if not exists project_role (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references project(id) on delete cascade,
  nombre_rol  text not null                          -- 'Lider' | 'Dev' | ...
);

create table if not exists assignment (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references project(id) on delete cascade,
  project_role_id uuid not null references project_role(id) on delete cascade,
  contributor_id  uuid not null references contributor(id),
  estado          text not null default 'Active'     -- Active|Removed
);

create table if not exists milestone (
  id                  uuid primary key default gen_random_uuid(),
  project_id          uuid not null references project(id) on delete cascade,
  project_role_id     uuid not null references project_role(id) on delete cascade,
  assignment_id       uuid references assignment(id),
  titulo              text not null,
  entregable          text,
  criterio_aceptacion text,
  monto               numeric(20,7) not null default 0,
  orden               int not null default 0,
  estado              text not null default 'Pending', -- Pending|Submitted|Approved|Released|Rejected
  escrow_index        int,
  tx_hash             text,
  created_at          timestamptz default now()
);

create table if not exists approval (   -- log de transiciones (auditoría)
  id           uuid primary key default gen_random_uuid(),
  milestone_id uuid not null references milestone(id) on delete cascade,
  actor_pubkey text not null,
  accion       text not null,          -- submit|approve|reject|fund|release
  comentario   text,
  created_at   timestamptz default now()
);

create index if not exists idx_milestone_project on milestone(project_id);
create index if not exists idx_role_project on project_role(project_id);
create index if not exists idx_assignment_project on assignment(project_id);
create index if not exists idx_approval_milestone on approval(milestone_id);

-- ===== Fase A: Reputación (idempotente) =====
-- Calidad del milestone (1-5) que el supervisor asigna al aprobar.
alter table milestone add column if not exists quality int;
-- Tipo de proyecto (define % al treasury en Fase B).
alter table project add column if not exists tipo text not null default 'Operativo';

create table if not exists reputation_event (
  id             uuid primary key default gen_random_uuid(),
  contributor_id uuid not null references contributor(id) on delete cascade,
  project_id     uuid references project(id) on delete set null,
  milestone_id   uuid references milestone(id) on delete set null,
  kind           text not null default 'milestone_approved',
  points         int not null default 0,
  created_at     timestamptz default now()
);
create index if not exists idx_repevent_contributor on reputation_event(contributor_id);

-- Score acumulado por contribuidor.
create or replace view contributor_score as
select c.id as contributor_id, c.wallet_pubkey, c.nombre,
       coalesce(sum(re.points), 0)::int as score,
       count(distinct re.project_id)     as projects_done,
       max(re.created_at)                as last_updated
from contributor c
left join reputation_event re on re.contributor_id = c.id
group by c.id, c.wallet_pubkey, c.nombre;

-- ===== Fase C: NFTs de trabajo (Pasaporte) =====
create table if not exists work_nft (
  id             uuid primary key default gen_random_uuid(),
  contributor_id uuid not null references contributor(id) on delete cascade,
  project_id     uuid references project(id) on delete set null,
  score          int not null default 0,
  hash           text not null,        -- huella verificable (sha256)
  image_ref      text,
  contract_id    text,                 -- se llena en el pase on-chain
  token_id       text,
  tx_hash        text,
  created_at     timestamptz default now(),
  unique (contributor_id, project_id)
);
create index if not exists idx_worknft_contributor on work_nft(contributor_id);

-- ===== Fase B: Tesoro + Token de comunidad =====
create table if not exists treasury_ledger (
  id         uuid primary key default gen_random_uuid(),
  direction  text not null check (direction in ('in','out')),
  amount     numeric(20,7) not null default 0,
  asset      text not null default 'USDC',
  ref_type   text,
  ref_id     uuid,
  project_id uuid references project(id) on delete set null,
  created_at timestamptz default now()
);
create index if not exists idx_treasury_created on treasury_ledger(created_at);

create table if not exists token_grant (
  id             uuid primary key default gen_random_uuid(),
  contributor_id uuid not null references contributor(id) on delete cascade,
  project_id     uuid references project(id) on delete set null,
  amount         numeric(20,7) not null default 0,
  tx_hash        text,
  created_at     timestamptz default now()
);
create index if not exists idx_tokengrant_contributor on token_grant(contributor_id);

-- ===== Fase D: Gobernanza =====
create table if not exists proposal (
  id          uuid primary key default gen_random_uuid(),
  titulo      text not null,
  descripcion text,
  tipo        text not null default 'general',   -- general|project|treasury|governance
  estado      text not null default 'Open',       -- Open|Approved|Rejected|Vetoed
  created_by  text not null,
  created_at  timestamptz default now()
);

create table if not exists vote (
  id             uuid primary key default gen_random_uuid(),
  proposal_id    uuid not null references proposal(id) on delete cascade,
  contributor_id uuid not null references contributor(id) on delete cascade,
  choice         text not null check (choice in ('yes','no')),
  weight         int not null default 1,
  created_at     timestamptz default now(),
  unique (proposal_id, contributor_id)
);
create index if not exists idx_vote_proposal on vote(proposal_id);

create table if not exists guardian (
  contributor_id uuid primary key references contributor(id) on delete cascade,
  since          timestamptz default now()
);

-- ===== Fase E: Ágora (marketplace abierto + aplicación) =====
alter table contributor add column if not exists discord_handle text;

create table if not exists application (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references project(id) on delete cascade,
  project_role_id uuid not null references project_role(id) on delete cascade,
  contributor_id  uuid not null references contributor(id) on delete cascade,
  mensaje         text,
  estado          text not null default 'Pending', -- Pending|Accepted|Rejected
  created_at      timestamptz default now(),
  unique (project_id, project_role_id, contributor_id)
);
create index if not exists idx_application_project on application(project_id);

-- ===== Fase F: Nodos + eventos globales (modelo PizzaDAO) =====
create table if not exists node (
  id          uuid primary key default gen_random_uuid(),
  ciudad      text not null,
  pais        text,
  lead_pubkey text not null,
  estado      text not null default 'Active',  -- Active|Paused
  created_at  timestamptz default now()
);

create table if not exists event (
  id         uuid primary key default gen_random_uuid(),
  node_id    uuid not null references node(id) on delete cascade,
  titulo     text not null,
  fecha      date,
  narrativa  text,
  estado     text not null default 'Planned',  -- Planned|Done
  created_at timestamptz default now()
);

create table if not exists event_report (
  id               uuid primary key default gen_random_uuid(),
  event_id         uuid not null references event(id) on delete cascade,
  asistentes       int default 0,
  metricas         text,
  reputation_award int default 0,
  created_at       timestamptz default now()
);
