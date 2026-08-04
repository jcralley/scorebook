import { defineConfig } from 'vite'

// The application entry point is src/index.html. Point Vite's root at src/ so
// the dev server serves it at / and `vite build` can resolve it as the entry.
export default defineConfig(({ command }) => ({
  root: 'src',
  // GitHub Pages serves this project site under /scorebook/, so the production
  // build needs that base for assets to resolve. The dev server stays at /.
  base: command === 'build' ? '/scorebook/' : '/',
  // Bind to all interfaces (0.0.0.0) so the dev server is reachable from the host
  // when running inside a devcontainer; the default localhost-only bind is not forwarded.
  server: { host: true },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
}))
