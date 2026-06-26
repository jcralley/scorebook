import { defineConfig } from 'vite'

// The application entry point is src/index.html. Point Vite's root at src/ so
// the dev server serves it at / and `vite build` can resolve it as the entry.
export default defineConfig({
  root: 'src',
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
})
