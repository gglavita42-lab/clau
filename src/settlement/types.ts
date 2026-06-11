// Interfaz de pagos. TODO el sistema habla SOLO con esta interfaz,
// nunca con Trustless Work directamente. Así podemos cambiar de proveedor
// (Mock -> Trustless Work -> motor propio de Harmony) sin reescribir nada.

export interface MilestoneInput {
  id: string
  monto: string
  titulo: string
  orden: number
}

export interface EscrowRef {
  escrowId: string // opaco para el resto del sistema
}

export interface ReleaseResult {
  txHash: string
}

export interface EscrowStatus {
  funded: boolean
  milestones: { index: number; released: boolean }[]
}

export interface CreateEscrowResult extends EscrowRef {
  milestoneIndex: Record<string, number> // milestoneId -> índice dentro del escrow
}

export interface SettlementProvider {
  createEscrow(projectId: string, milestones: MilestoneInput[]): Promise<CreateEscrowResult>
  fund(ref: EscrowRef, totalAmount: string): Promise<void>
  approveAndRelease(ref: EscrowRef, milestoneIndex: number): Promise<ReleaseResult>
  getStatus(ref: EscrowRef): Promise<EscrowStatus>
}
