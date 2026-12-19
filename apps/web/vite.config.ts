/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * `VITE_API_URL` se usa solo en desarrollo (por ejemplo en `.env.local`).
 * En producción la URL de la API llega por `/config.json` (ver `src/config.ts`).
 */
export default defineConfig({
  plugins: [react()],
  envPrefix: 'VITE_',
  server: { port: 5173, strictPort: true },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
