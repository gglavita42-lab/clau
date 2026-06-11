import type { Request, Response, NextFunction } from 'express'

// Allowlist de Product Owners (pubkeys). Se lee en cada request para
// que los tests puedan ajustar el entorno dinámicamente.
export function getPOAllowlist(): string[] {
  return (process.env.PO_WALLET_PUBKEYS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

// Deriva el contexto (pubkey + si es PO) desde el header X-Wallet-Pubkey.
export function walletContext(req: Request, _res: Response, next: NextFunction) {
  const pubkey = req.header('X-Wallet-Pubkey')?.trim() || undefined
  req.pubkey = pubkey
  req.isPO = !!pubkey && getPOAllowlist().includes(pubkey)
  next()
}

export function requireWallet(req: Request, res: Response, next: NextFunction) {
  if (!req.pubkey) return res.status(401).json({ error: 'Conecta tu wallet para continuar.' })
  next()
}

export function requirePO(req: Request, res: Response, next: NextFunction) {
  if (!req.pubkey) return res.status(401).json({ error: 'Conecta tu wallet para continuar.' })
  if (!req.isPO) return res.status(403).json({ error: 'Solo el Product Owner puede hacer esto.' })
  next()
}
