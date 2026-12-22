import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
import { gameIcons } from './build/icons-plugin';

export default defineConfig({
  plugins: [gameIcons(import.meta.dirname)],
  build: {
    // /assets/ is reserved for images uploaded to the server.
    assetsDir: 'files',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        editor: resolve(import.meta.dirname, 'editor.html'),
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
