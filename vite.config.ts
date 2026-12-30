import { cloudflare } from '@cloudflare/vite-plugin'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { defineConfig, normalizePath } from 'vite'

// The project's own build output only: a bare '**/dist/**' would also block packages in node_modules.
const buildOutput = `${normalizePath(fileURLToPath(new URL('./dist', import.meta.url)))}/**`

// `vite --mode test-run`: fake secret and its own database (test-run/wrangler.jsonc).
const testRun = {
  configPath: './test-run/wrangler.jsonc',
  persistState: { path: './test-run/.wrangler/state' },
}

export default defineConfig(({ mode }) => ({
  plugins: [vue(), cloudflare({ remoteBindings: false, ...(mode === 'test-run' && testRun) })],
  server: {
    // Its own port, so it cannot be taken for the dev server.
    ...(mode === 'test-run' && { port: 5174, strictPort: true }),
    fs: {
      // The dev server must not hand out project files that are not part of the web app.
      // Setting `deny` replaces Vite's defaults, so they are repeated here.
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '.dev.vars*',
        '**/.wrangler/**',
        '**/migrations/**',
        '**/docs/**',
        'wrangler.jsonc',
        'package.json',
        'package-lock.json',
        '**/test-run/**',
        buildOutput,
      ],
    },
  },
}))
