# ZELENA dApp — Backend (Fase 1)

Node 20 + Express + PostgreSQL. Capa de pagos detrás de `SettlementProvider`
(`mock` por defecto; `trustless` en Fase 5).

## Requisitos
- PostgreSQL local (tienes pgAdmin) con una base **nueva** llamada `dappzelena`.
- Node 20+.

## Setup
1. Copia las variables de entorno y pon tu contraseña de Postgres:
   ```
   cp ../.env.example ../.env      # y edita DATABASE_URL
   ```
   `.env` vive en la raíz del proyecto y **no** se sube al repo.

2. Instala dependencias (ya hecho):
   ```
   npm install
   ```

3. Crea las tablas y carga el seed de Odoo:
   ```
   npm run db:migrate
   npm run db:seed
   ```

4. Levanta la API:
   ```
   npm run dev        # http://localhost:3001/api
   ```

## Tests
```
npm test             # ciclo completo con MockProvider
```
Los tests aplican el esquema y limpian las tablas antes de correr.

## Estructura
```
src/
  db/        schema.sql · pool · migrate · seed
  settlement/ types · mock · trustlessWork · index   (interfaz de pagos)
  routes.ts  todos los endpoints (/api/...)
  auth.ts    wallet = identidad; PO por allowlist
  app.ts     createApp() (para tests)
  server.ts  arranque
test/
  api.test.ts
```

## Variables clave (`.env`)
- `DATABASE_URL` — conexión a `dappzelena`.
- `PO_WALLET_PUBKEYS` — pubkeys del Product Owner (allowlist).
- `SETTLEMENT_PROVIDER` — `mock` | `trustless`.
