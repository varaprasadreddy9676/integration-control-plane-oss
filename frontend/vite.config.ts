/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'url';

const normalizeBasePath = (raw: string | undefined): string => {
  const segments = (raw || '/').trim().replace(/^\/+|\/+$/g, '');
  return segments ? `/${segments}/` : '/';
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [react()],
    base: normalizeBasePath(process.env.VITE_BASE_PATH ?? env.VITE_BASE_PATH),
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    server: {
      port: 5174,
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (
              id.includes('/node_modules/react/') ||
              id.includes('/node_modules/react-dom/') ||
              id.includes('/node_modules/react-router-dom/') ||
              id.includes('/node_modules/react-router/')
            ) {
              return 'vendor-react';
            }
            if (id.includes('/node_modules/@tanstack/react-query/')) {
              return 'vendor-query';
            }
          },
        },
      },
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/tests/setup.ts'],
      exclude: ['node_modules', 'dist'],
      // Vitest's 5000ms default is too tight for slower/contended machines
      // (observed: a Windows box needed 30s+ for the same 87 tests that pass in
      // under 10s on CI and on macOS). Raising the floor avoids false failures
      // on legitimately slow environments without hiding a real hang — a test
      // that's actually stuck still times out, just later.
      testTimeout: 20000,
      coverage: {
        provider: 'v8',
        reporter: ['text', 'lcov'],
        exclude: ['node_modules/', 'dist/', 'src/tests/'],
      },
    },
  };
});
