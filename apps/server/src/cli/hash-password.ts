import { text } from 'node:stream/consumers'
import { hashPassword } from '../modules/auth/password.js'

if (!process.argv[2] && process.stdin.isTTY) {
  console.error('Pass a password argument or pipe the password via stdin.')
  process.exitCode = 1
} else {
  const password = process.argv[2] ?? (await text(process.stdin)).replace(/\r?\n$/, '')
  if (!password || password.length > 1024) throw new Error('Expected 1–1024 characters')
  console.log(await hashPassword(password))
}
