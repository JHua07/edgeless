import tailwind from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const backend = process.env.EDGELESS_DEV_BACKEND ?? 'http://localhost:3100'

export default defineConfig({
  plugins: [react(), tailwind()],
  server: {
    proxy: {
      '/api': { target: backend },
      '/i/': { target: backend },
      '/ws': { target: backend, ws: true },
      '/healthz': { target: backend },
    },
  },
})
