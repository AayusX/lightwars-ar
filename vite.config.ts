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
  build: {
    target: 'es2020',
    cssMinify: true,
    minify: 'esbuild',
  },
});
