import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Dev proxy: /api/agent → backend (8787), the rest of /api → platform (8788). See docs/api.md.
const AGENT = process.env.FORMA_AGENT_URL ?? 'http://localhost:8787'
const PLATFORM = process.env.FORMA_PLATFORM_URL ?? 'http://localhost:8788'

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    proxy: {
      '/api/agent': { target: AGENT, changeOrigin: true },
      '/api': { target: PLATFORM, changeOrigin: true },
      '/.well-known': { target: PLATFORM, changeOrigin: true },
    },
  },
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three') || id.includes('@react-three')) return 'three'
        },
      },
    },
  },
  test: { environment: 'node' },
} as import('vite').UserConfig)
