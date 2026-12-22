import { buildApp } from './app.js'

const app = await buildApp()
try {
  const address = await app.listen({ host: app.env.HOST, port: app.env.PORT })
  console.log('Edgeless listening on', address)
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => void app.close())
  }
} catch (error) {
  await app.close()
  throw error
}
