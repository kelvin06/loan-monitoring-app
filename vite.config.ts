import { cloudflare } from '@cloudflare/vite-plugin'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue(), cloudflare({ remoteBindings: false })],
  server: {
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
      ],
    },
  },
})
