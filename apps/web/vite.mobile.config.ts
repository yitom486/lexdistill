import path from 'node:path';
import { defineConfig } from 'vite';
import web from './vite.config';

export default defineConfig({
  ...web,
  root: path.resolve(__dirname, 'mobile'),
  publicDir: false,
  build: {
    outDir: path.resolve(__dirname, '../mobile/dist'),
    emptyOutDir: true,
    target: ['chrome105', 'safari16.4'],
  },
});
