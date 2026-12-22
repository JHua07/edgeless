import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export interface StorageProvider {
  put(key: string, data: Uint8Array | Readable): Promise<void>
  getStream(key: string): Promise<Readable>
  head(key: string): Promise<{ size: number } | null>
  delete(key: string): Promise<void>
  getUsageBytes(): Promise<number>
}

async function inspect(path: string) {
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink()) throw new Error('Storage links are not permitted')
    return info
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export function storageSegments(key: string) {
  if (!/^[\w-][\w.-]{0,199}$/.test(key) || key.endsWith('.') ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(key)) {
    throw new Error('Invalid storage key')
  }
  const prefix = key.replaceAll('.', '_').padEnd(4, '_')
  return [prefix.slice(0, 2), prefix.slice(2, 4), key] as const
}

export class LocalDiskStorage implements StorageProvider {
  private readonly root: string

  constructor(dataDir: string) {
    this.root = resolve(dataDir, 'assets')
  }

  private async path(key: string) {
    const [a, b] = storageSegments(key)
    const first = join(this.root, a)
    const second = join(first, b)
    await Promise.all([this.root, first, second].map(inspect))
    return join(second, key)
  }

  async put(key: string, data: Uint8Array | Readable) {
    const path = await this.path(key)
    await mkdir(dirname(path), { recursive: true })
    const temp = join(dirname(path), '.' + randomUUID())
    try {
      await pipeline(data instanceof Uint8Array ? [data] : data, createWriteStream(temp, { flags: 'wx' }))
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
  }

  async getStream(key: string) {
    const path = await this.path(key)
    if (!(await inspect(path))?.isFile()) throw new Error('Missing storage object')
    return createReadStream(path)
  }

  async head(key: string) {
    const info = await inspect(await this.path(key))
    return info?.isFile() ? { size: info.size } : null
  }

  async delete(key: string) {
    await rm(await this.path(key), { force: true })
  }

  async getUsageBytes() {
    async function sum(directory: string): Promise<number> {
      let bytes = 0
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) bytes += await sum(path)
        else if (entry.isFile()) bytes += (await inspect(path))?.size ?? 0
      }
      return bytes
    }
    return (await inspect(this.root)) ? sum(this.root) : 0
  }
}
