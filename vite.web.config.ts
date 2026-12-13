import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ASSET_INDEX, MAX_INDEX_BYTES, hashedAsset } from './src/server/http/assetIndex.js';
import { bundleMonacoFallbackWorker, verifyEmittedRendererModules } from './scripts/renderer-build-plugins.js';

const outDir = path.resolve('dist/web');

/** Separate browser artifact. It neither starts a Vite server nor touches dist/renderer. */
export default defineConfig({
  plugins: [bundleMonacoFallbackWorker(), react(), {
    name: 'fate-web-index',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const index: Record<string, string> = {};
        for (const output of Object.values(bundle)) {
          if (!hashedAsset.test(output.fileName)) continue;
          const bytes = output.type === 'chunk' ? output.code : output.source;
          index[output.fileName] = createHash('sha256').update(bytes).digest('hex');
        }
        const source = JSON.stringify(index);
        if (Buffer.byteLength(source) > MAX_INDEX_BYTES) this.error('The web asset index exceeds the host limit.');
        this.emitFile({ type: 'asset', fileName: ASSET_INDEX, originalFileName: 'vite.web.config.ts', source });
      },
    },
    async closeBundle() {
      // The dedicated source entry is web.html; the HTTP server serves / as index.html.
      await fs.rename(path.join(outDir, 'web.html'), path.join(outDir, 'index.html'));
    },
  }, verifyEmittedRendererModules()],
  base: '/',
  resolve: {
    alias: {
      '@renderer': path.resolve('src/renderer'),
      '@shared': path.resolve('src/shared'),
      'monaco-editor-esm': path.resolve('node_modules/monaco-editor/esm/vs'),
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: { input: path.resolve('web.html') },
  },
});
