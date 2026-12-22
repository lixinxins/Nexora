import { fileURLToPath } from 'node:url'
import { pdfAssetsPlugin } from './build/pdf-assets.js'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import process from 'node:process'
const host = process.env.TAURI_DEV_HOST

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react(), pdfAssetsPlugin()],
  resolve: { dedupe: ['react', 'react-dom'], alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  worker: { format: 'es' },
  // Include the worker and lazily loaded editor dependencies in the initial scan.
  optimizeDeps: {
    include: [
      'sql.js',
      '@tanstack/react-virtual',
      '@codemirror/view',
      '@codemirror/lang-sql',
      'sql-formatter',
      '@xterm/xterm',
      '@bytemd/react'
    ]
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || '127.0.0.1',
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ['**/src-tauri/**']
    }
  }
}))
