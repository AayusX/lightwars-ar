import { defineConfig } from 'vite';

// Deliberately tiny build: no framework runtime ships to the phone.
// Everything the player downloads is the game code below (target < 120 KB gz).
export default defineConfig({
  build: {
    target: 'es2020',
    cssMinify: true,
    minify: 'esbuild',
  },
});
