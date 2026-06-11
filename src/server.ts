import 'dotenv/config'
import { createApp } from './app'

const PORT = Number(process.env.PORT ?? 3001)
const app = createApp()

app.listen(PORT, () => {
  console.log(`\n🟢 ZELENA dApp API en http://localhost:${PORT}/api`)
  console.log(`   Proveedor de pagos: ${process.env.SETTLEMENT_PROVIDER ?? 'mock'}`)
  console.log(`   Red Stellar: ${process.env.STELLAR_NETWORK ?? 'testnet'}\n`)
})
