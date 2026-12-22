import tailwind from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'

const backend = process.env.EDGELESS_DEV_BACKEND ?? 'http://localhost:3100'

function pdfSupportAssets(): Plugin {
  return {
    name: 'edgeless-pdf-support-assets',
    apply: 'build',
    async buildStart() {
      const packageFile = createRequire(import.meta.url).resolve('pdfjs-dist/package.json')
      const root = dirname(packageFile)
      const { version } = JSON.parse(await readFile(packageFile, 'utf8')) as { version: string }
      for (const directory of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        await Promise.all((await readdir(join(root, directory), { withFileTypes: true })).filter(entry => entry.isFile())
          .map(async ({ name }) => this.emitFile({
            type: 'asset', fileName: `assets/pdf-support-${version}/${directory}/${name}`,
            source: await readFile(join(root, directory, name)),
          })))
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwind(), pdfSupportAssets()],
  server: {
    proxy: {
      '/api': { target: backend },
      '/i/': { target: backend },
      '/ws': { target: backend, ws: true },
      '/healthz': { target: backend },
    },
  },
})
