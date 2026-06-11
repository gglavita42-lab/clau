import { randomUUID } from 'node:crypto'
import type {
  SettlementProvider,
  MilestoneInput,
  EscrowRef,
  ReleaseResult,
  EscrowStatus,
  CreateEscrowResult,
} from './types'

interface MockEscrow {
  escrowId: string
  projectId: string
  funded: boolean
  total: string
  milestones: { index: number; milestoneId: string; monto: string; released: boolean }[]
}

// Proveedor de pruebas: guarda el estado en memoria y devuelve tx fake.
// Permite construir y testear TODO el flujo sin depender de Trustless Work.
export class MockProvider implements SettlementProvider {
  private escrows = new Map<string, MockEscrow>()

  async createEscrow(projectId: string, milestones: MilestoneInput[]): Promise<CreateEscrowResult> {
    const escrowId = `mock-escrow-${randomUUID()}`
    const ordered = [...milestones].sort((a, b) => a.orden - b.orden)
    const milestoneIndex: Record<string, number> = {}
    const ms = ordered.map((m, index) => {
      milestoneIndex[m.id] = index
      return { index, milestoneId: m.id, monto: m.monto, released: false }
    })
    this.escrows.set(escrowId, {
      escrowId,
      projectId,
      funded: false,
      total: '0',
      milestones: ms,
    })
    return { escrowId, milestoneIndex }
  }

  async fund(ref: EscrowRef, totalAmount: string): Promise<void> {
    const e = this.get(ref)
    e.funded = true
    e.total = totalAmount
  }

  async approveAndRelease(ref: EscrowRef, milestoneIndex: number): Promise<ReleaseResult> {
    const e = this.get(ref)
    if (!e.funded) throw new Error('escrow no financiado')
    const m = e.milestones.find((x) => x.index === milestoneIndex)
    if (!m) throw new Error('milestone fuera de rango en el escrow')
    if (m.released) throw new Error('milestone ya liberado')
    m.released = true
    return { txHash: `mock-tx-${randomUUID()}` }
  }

  async getStatus(ref: EscrowRef): Promise<EscrowStatus> {
    const e = this.get(ref)
    return {
      funded: e.funded,
      milestones: e.milestones.map((m) => ({ index: m.index, released: m.released })),
    }
  }

  private get(ref: EscrowRef): MockEscrow {
    const e = this.escrows.get(ref.escrowId)
    if (!e) throw new Error(`escrow no encontrado: ${ref.escrowId}`)
    return e
  }
}
