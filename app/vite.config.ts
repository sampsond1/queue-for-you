import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig(() => ({
  // Cloudflare Pages serves the app at the domain root. GitHub Pages sets
  // VITE_BASE_PATH to retain its legacy repository subpath during migration.
  base: process.env.VITE_BASE_PATH ?? '/',
  plugins: [react()],
}))
