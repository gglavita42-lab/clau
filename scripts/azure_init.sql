-- Estructura de la dApp ZELENA para harmony (Azure PostgreSQL 17).
-- gen_random_uuid() es nativo en PG13+, no requiere pgcrypto.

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
  estado            text not null default 'Draft',
  es_publico        boolean default false,
  escrow_ref        text,
  created_by        text not null,
  created_at        timestamptz default now()
);

create table if not exists project_role (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references project(id) on delete cascade,
  nombre_rol  text not null
);

create table if not exists assignment (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references project(id) on delete cascade,
  project_role_id uuid not null references project_role(id) on delete cascade,
  contributor_id  uuid not null references contributor(id),
  estado          text not null default 'Active'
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
  estado              text not null default 'Pending',
  escrow_index        int,
  tx_hash             text,
  created_at          timestamptz default now()
);

create table if not exists approval (
  id           uuid primary key default gen_random_uuid(),
  milestone_id uuid not null references milestone(id) on delete cascade,
  actor_pubkey text not null,
  accion       text not null,
  comentario   text,
  created_at   timestamptz default now()
);

create index if not exists idx_milestone_project on milestone(project_id);
create index if not exists idx_role_project on project_role(project_id);
create index if not exists idx_assignment_project on assignment(project_id);
create index if not exists idx_approval_milestone on approval(milestone_id);

-- Seed: proyecto Odoo (PO = pubkey actual de la allowlist)
with p as (
  insert into project (titulo, descripcion, area, partner, presupuesto_total, es_publico, estado, created_by)
  values (
    'Implementacion de Odoo — [CLIENTE]',
    'Puesta en marcha de Odoo: entorno, modulos base y modulos clave.',
    'ERP', 'Odoo', 100, true, 'Published',
    'GCLCSPTNQFPODOE4BVWRQTIURZ5KTOBPEKAX2R5QPZZIZINLMSJG3E7X'
  )
  returning id
), r as (
  insert into project_role (project_id, nombre_rol)
  select id, 'Dev' from p
  returning id, project_id
)
insert into milestone (project_id, project_role_id, titulo, criterio_aceptacion, monto, orden)
select r.project_id, r.id, m.titulo, m.criterio, m.monto, m.orden
from r, (values
  ('Entorno + modulos base', 'acceso funcional verificado', 40, 1),
  ('Modulos clave (ventas/inventario)', 'flujos de prueba pasan', 60, 2)
) as m(titulo, criterio, monto, orden);
