import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  define: {
    __BUILD_VERSION__: JSON.stringify(Date.now().toString(36)),
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
});
