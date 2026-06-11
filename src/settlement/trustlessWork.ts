import { Keypair, TransactionBuilder, Networks } from '@stellar/stellar-sdk'
import type {
  SettlementProvider,
  MilestoneInput,
  EscrowRef,
  ReleaseResult,
  EscrowStatus,
  CreateEscrowResult,
} from './types'

// Implementación contra la API ACTUAL de Trustless Work (multi-release).
// Patrón de la API: cada endpoint devuelve `unsignedTransaction` (XDR) →
// se firma con la clave del firmante → se envía a /helper/send-transaction.
//
// Auth: header `x-api-key`. Base por defecto: https://api.trustlesswork.com
//
// NOTA (activación real el 18-jun con v2.0 + credenciales):
//  - Los roles (approver/serviceProvider/releaseSigner/disputeResolver/platformAddress)
//    se fijan al firmante del backend (el PO en el demo).
//  - El `receiver` de cada milestone usa TW_DEFAULT_RECEIVER si está definido;
//    al ir a producción se pasará la pubkey real del contribuidor responsable.

const API = process.env.TRUSTLESS_WORK_API_URL || 'https://api.trustlesswork.com'
const NETWORK_PASSPHRASE = Networks.TESTNET

function config() {
  const apiKey = process.env.TRUSTLESS_WORK_API_KEY
  const secret = process.env.TW_SIGNER_SECRET
  if (!apiKey) throw new Error('Falta TRUSTLESS_WORK_API_KEY en el entorno.')
  if (!secret) throw new Error('Falta TW_SIGNER_SECRET (clave secreta de testnet del firmante).')
  return { apiKey, signer: Keypair.fromSecret(secret) }
}

async function twFetch(method: string, path: string, apiKey: string, body?: unknown) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data: any = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(`Trustless Work ${path} -> ${res.status} ${data?.message || data?.error || ''}`)
  }
  return data
}

export class TrustlessWorkProvider implements SettlementProvider {
  private apiKey: string
  private signer: Keypair

  constructor() {
    const c = config()
    this.apiKey = c.apiKey
    this.signer = c.signer
  }

  private get pub() {
    return this.signer.publicKey()
  }

  // Firma el XDR devuelto por TW y lo envía a la blockchain vía /helper/send-transaction.
  private async signAndSend(unsignedTransaction: string) {
    if (!unsignedTransaction) throw new Error('Trustless Work no devolvió unsignedTransaction.')
    const tx = TransactionBuilder.fromXDR(unsignedTransaction, NETWORK_PASSPHRASE)
    tx.sign(this.signer)
    const signedXdr = tx.toXDR()
    return twFetch('POST', '/helper/send-transaction', this.apiKey, { signedXdr })
  }

  async createEscrow(projectId: string, milestones: MilestoneInput[]): Promise<CreateEscrowResult> {
    const ordered = [...milestones].sort((a, b) => a.orden - b.orden)
    const milestoneIndex: Record<string, number> = {}
    const receiver = process.env.TW_DEFAULT_RECEIVER || this.pub

    const msBody = ordered.map((m, i) => {
      milestoneIndex[m.id] = i
      return { description: m.titulo, amount: Number(m.monto), receiver }
    })

    const trustline = process.env.USDC_ISSUER
      ? { symbol: process.env.USDC_ASSET_CODE || 'USDC', address: process.env.USDC_ISSUER }
      : undefined

    const body = {
      signer: this.pub,
      engagementId: projectId,
      title: `ZELENA ${projectId.slice(0, 8)}`,
      description: 'Escrow de proyecto ZELENA',
      roles: {
        approver: this.pub,
        serviceProvider: this.pub,
        platformAddress: this.pub,
        releaseSigner: this.pub,
        disputeResolver: this.pub,
      },
      platformFee: 0,
      milestones: msBody,
      trustline,
    }

    const deploy = await twFetch('POST', '/deployer/multi-release', this.apiKey, body)
    const sent = await this.signAndSend(deploy.unsignedTransaction)
    const escrowId = sent?.contractId || sent?.escrow?.contractId || deploy?.contractId
    if (!escrowId) throw new Error('No se obtuvo el contractId del escrow desplegado.')
    return { escrowId, milestoneIndex }
  }

  async fund(ref: EscrowRef, totalAmount: string): Promise<void> {
    const r = await twFetch('POST', '/escrow/multi-release/fund-escrow', this.apiKey, {
      contractId: ref.escrowId,
      signer: this.pub,
      amount: Number(totalAmount),
    })
    await this.signAndSend(r.unsignedTransaction)
  }

  async approveAndRelease(ref: EscrowRef, milestoneIndex: number): Promise<ReleaseResult> {
    const idx = String(milestoneIndex)

    // 1) Aprobar el milestone
    const approve = await twFetch('POST', '/escrow/multi-release/approve-milestone', this.apiKey, {
      contractId: ref.escrowId,
      milestoneIndex: idx,
      approver: this.pub,
    })
    await this.signAndSend(approve.unsignedTransaction)

    // 2) Liberar los fondos de ese milestone
    const release = await twFetch('POST', '/escrow/multi-release/release-milestone-funds', this.apiKey, {
      contractId: ref.escrowId,
      releaseSigner: this.pub,
      milestoneIndex: idx,
    })
    const sent = await this.signAndSend(release.unsignedTransaction)
    const txHash = sent?.txHash || sent?.hash || sent?.transactionHash || ''
    return { txHash }
  }

  async getStatus(ref: EscrowRef): Promise<EscrowStatus> {
    const data = await twFetch(
      'GET',
      `/helper/get-escrow-by-contract-ids?contractIds[]=${encodeURIComponent(ref.escrowId)}`,
      this.apiKey,
    )
    const escrow = Array.isArray(data) ? data[0] : (data?.escrows?.[0] ?? data)
    const milestones = (escrow?.milestones ?? []).map((m: any, i: number) => ({
      index: i,
      released: !!(m?.flags?.released ?? m?.released),
    }))
    const funded = Number(escrow?.balance ?? 0) > 0 || !!escrow?.flags?.funded
    return { funded, milestones }
  }
}
