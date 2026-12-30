import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Where the Flask backend is listening during development. Only this one
// line knows the backend's port -- the browser bundle never does, because
// requests go to the relative path /api and Vite forwards them from here
// (see the proxy below). Override without editing the file:
//
//   API_PROXY_TARGET=http://localhost:8010 npm run dev
//
const API_PROXY_TARGET = process.env.API_PROXY_TARGET || 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // Proxying /api instead of calling the backend cross-origin means the
      // browser only ever talks to the dev server, so:
      //   - CORS is not involved in development at all,
      //   - no backend host/port is baked into the bundle,
      //   - dev matches production, where nginx/IIS proxies /api the same way.
      '/api': {
        target: API_PROXY_TARGET,
        changeOrigin: true,
      },
    },
  },
})
