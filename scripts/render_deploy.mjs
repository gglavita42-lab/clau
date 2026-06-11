// Crea el web service 'zelena' en Render vía API. Sin secretos en el archivo:
// las credenciales llegan por variables de entorno.
const KEY = process.env.RENDER_API_KEY
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }

const owners = await (await fetch('https://api.render.com/v1/owners', { headers: H })).json()
const ownerId = Array.isArray(owners) ? owners[0]?.owner?.id : undefined
console.log('owner:', ownerId, '-', owners?.[0]?.owner?.name)
if (!ownerId) {
  console.log('No se pudo obtener owner. Respuesta:', JSON.stringify(owners).slice(0, 500))
  process.exit(1)
}

const body = {
  type: 'web_service',
  name: process.env.SVC_NAME || 'zelena',
  ownerId,
  repo: process.env.REPO_URL || 'https://github.com/gglavita42-lab/dao-zelena',
  branch: 'main',
  autoDeploy: 'yes',
  ...(process.env.ROOT_DIR ? { rootDir: process.env.ROOT_DIR } : {}),
  serviceDetails: {
    env: 'node',
    plan: 'free',
    region: 'oregon',
    healthCheckPath: '/api/health',
    envSpecificDetails: { buildCommand: 'npm install', startCommand: 'npm start' },
  },
  envVars: [
    { key: 'SETTLEMENT_PROVIDER', value: 'mock' },
    { key: 'STELLAR_NETWORK', value: 'testnet' },
    { key: 'DATABASE_URL', value: process.env.DB_URL },
    { key: 'PO_WALLET_PUBKEYS', value: process.env.PO_KEYS },
  ],
}

const res = await fetch('https://api.render.com/v1/services', {
  method: 'POST',
  headers: H,
  body: JSON.stringify(body),
})
const out = await res.json()
console.log('HTTP', res.status)
const svc = out?.service || out
console.log('id:', svc?.id)
console.log('url:', svc?.serviceDetails?.url || svc?.dashboardUrl)
console.log('dashboard:', svc?.dashboardUrl)
if (res.status >= 400) console.log('ERROR:', JSON.stringify(out).slice(0, 800))
