import { defineConfig } from 'vite';

// base './' keeps the build relocatable so it works on Vercel, GitHub Pages
// (which serves from /<repo>/), or any static host without changes.
export default defineConfig({
  base: './',
  build: {
    target: 'es2019',
    chunkSizeWarningLimit: 1200,
  },
});
