import { argon2id, hash, verify } from 'argon2'

export const hashPassword = (password: string) => hash(password, { type: argon2id })
export const verifyPassword = (encoded: string, password: string) => verify(encoded, password)
