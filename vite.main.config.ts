import { defineConfig } from 'vite';
import path from 'node:path';

export default defineConfig({
  build: {
    lib: {
      entry: path.resolve('src/main/index.ts'),
      formats: ['es'],
      fileName: () => 'index.js',
    },
    outDir: path.resolve('dist/main'),
    emptyOutDir: true,
    license: { fileName: 'MAIN_LICENSES.md' },
    target: 'node22',
    minify: 'oxc',
    rollupOptions: {
      // Share Pi's model providers, Durable storage and Chord context with
      // the SDK, using the same external modules as the independent host.
      external: (id) => id === '@earendil-works/pi-durable' || id.startsWith('@earendil-works/pi-durable/')
        || id === '@earendil-works/chord' || id.startsWith('@earendil-works/chord/')
        || id === '@earendil-works/pi-ai'
        || id === 'electron' || id.startsWith('node:') || id === 'yauzl' || id === 'node-pty' || id === 'transcribe-cpp' || id === 'uiohook-napi' || id === '@earendil-works/pi-coding-agent' || id.startsWith('@modelcontextprotocol/sdk/'),
    },
  },
});
