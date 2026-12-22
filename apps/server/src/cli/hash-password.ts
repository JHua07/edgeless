import { hashPassword } from '../modules/auth/password.js'

async function readPassword() {
  if (process.argv[2] !== undefined) return process.argv[2]
  if (process.stdin.isTTY) return
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 4096) return
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '')
}

const password = await readPassword()
if (!password || password.length > 1024) {
  console.error('Expected a password of 1–1024 characters (stdin limit 4096 bytes).')
  process.exitCode = 1
} else {
  console.log(await hashPassword(password))
}
