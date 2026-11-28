import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'

export default defineConfig({
  plugins: [tanstackStart({ spa: { enabled: true } }), react()],
  server: { port: 3000, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3001' } },
})
