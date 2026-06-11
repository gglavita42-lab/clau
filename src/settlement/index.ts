import type { SettlementProvider } from './types'
import { MockProvider } from './mock'
import { TrustlessWorkProvider } from './trustlessWork'

// Selección del proveedor por variable de entorno: SETTLEMENT_PROVIDER=mock|trustless
let instance: SettlementProvider | null = null

export function getSettlementProvider(): SettlementProvider {
  if (instance) return instance
  const kind = (process.env.SETTLEMENT_PROVIDER ?? 'mock').toLowerCase()
  instance = kind === 'trustless' ? new TrustlessWorkProvider() : new MockProvider()
  return instance
}

// Útil para tests: forzar un proveedor concreto.
export function setSettlementProvider(p: SettlementProvider) {
  instance = p
}

export type { SettlementProvider }
