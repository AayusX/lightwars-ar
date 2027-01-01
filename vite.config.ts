import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

// Deliberately tiny build: no framework runtime ships to the phone.
// Everything the player downloads is the game code below (target < 120 KB gz).
//
// Set LIGHTWARS_HTTPS=1 (npm run dev:phone) to serve HTTPS with a
// self-signed cert — required for camera access when testing on a real
// phone over LAN. Production deploys have real certificates and never
// need this flag.
const useHttps = process.env.LIGHTWARS_HTTPS === '1';

export default defineConfig({
  plugins: useHttps ? [basicSsl()] : [],
  server: {
    // Same-origin Socket.IO proxy: phones connect to wss://<game-host>
    // and Vite forwards to the local relay on 8787. This avoids mixed
    // content (https page → ws:// relay) and port juggling on LAN/tunnels.
    proxy: {
      '/socket.io': {
        target: 'ws://localhost:8787',
        ws: true,
      },
    },
  },
  build: {
    target: 'es2020',
    cssMinify: true,
    minify: 'esbuild',
  },
});
