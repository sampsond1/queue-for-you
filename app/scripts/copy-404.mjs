import { copyFile } from 'node:fs/promises'

// GitHub Pages requires this SPA fallback for project-site deep links. Cloudflare
// Pages has its own SPA fallback and treats a root 404.html as a custom 404 page.
if (process.env.VITE_BASE_PATH) {
  await copyFile(new URL('../dist/index.html', import.meta.url), new URL('../dist/404.html', import.meta.url))
}
