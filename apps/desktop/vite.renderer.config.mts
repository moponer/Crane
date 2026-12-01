import { defineConfig, type Plugin } from 'vite';
import tailwindcss from '@tailwindcss/vite';

// The only inline script (theme bootstrap) lives in public/boot-theme.js, so a
// production build can drop 'unsafe-inline' from script-src. Dev keeps it
// because Vite's React refresh preamble is injected inline.
function strictProductionCsp(): Plugin {
  return {
    name: 'crane-strict-production-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace("script-src 'self' 'unsafe-inline'", "script-src 'self'");
    },
  };
}

// https://vitejs.dev/config
export default defineConfig({
  define: {
    'process.env.GOOSE_TUNNEL': JSON.stringify(process.env.GOOSE_TUNNEL !== 'no' && process.env.GOOSE_TUNNEL !== 'none'),
  },

  plugins: [tailwindcss(), strictProductionCsp()],

  // Vite caches a copy of @aaif/goose-acp-client and doesn't notice when we rebuild it
  // locally, so it serves stale code until you clear node_modules/.vite by hand.
  // Excluding it makes Vite always read the latest ui/goose-acp-client/dist build.
  // Dev-server only — release builds ignore optimizeDeps.
  optimizeDeps: {
    exclude: ['@aaif/goose-acp-client'],
  },

  build: {
    target: 'esnext'
  },
});
