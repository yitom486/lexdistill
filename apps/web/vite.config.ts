import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
  ],
  css: {
    postcss: {
      plugins: [{
        postcssPlugin: 'desktop-woff2',
        Once(root) {
          // 在 Vite 收集资源前移除 KaTeX 的旧浏览器回退字体，保留每个字形的 WOFF2。
          root.walkAtRules('font-face', face => {
            face.walkDecls('src', decl => {
              const primary = /^url\([^)]+\.woff2["']?\)\s*format\(["']woff2["']\)(?=\s*,)/i.exec(decl.value);
              if (primary) decl.value = primary[0];
            });
          });
        },
      }],
    },
  },
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      // Streamdown 对未收录的语言保留纯文本。只替换入口，保留引擎子路径。
      { find: /^shiki$/, replacement: 'shiki/bundle/web' },
    ],
  },
  server: {
    port: Number(process.env.VITE_PORT || process.env.PORT || 3000),
    // 严格绑定指定端口：端口由外部启动器（如 dev-desktop / dev-run）集中协调，
    // Vite 本身禁止未知的二次静默漂移。
    strictPort: true,
    // §7.2 纵深防御：构建产物不进 chokidar（dev 期间跑 build 也不应惊动 dev server）。
    // 注：网关侧已探针验证 bun --watch 只跟 import graph；Vite 侧保留此忽略为保险。
    watch: {
      ignored: ['**/dist/**', '**/*.tsbuildinfo'],
    },
  },
  build: {
    // 纯静态输出目录，未来直接作为 Tauri 的 frontendDist
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      // The pinned chat-ui entry only re-exports components. Keep the composer
      // without executing the unused Markdown, diagram and syntax plugins.
      treeshake: {
        moduleSideEffects: id => !id.endsWith('/@yitom/chat-ui/dist/index.js'),
      },
      output: {
        // Base UI 由 Rollup 按面板拆分，避免首页预加载配置页专用控件。
        // vendor 手动分包：只切顶层入口包，传递依赖交给默认分包算法
        // （此前按传递依赖枚举曾导致 chunk 循环，改回入口粒度后消除）。
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          // markdown 生态只认两个入口：其传递依赖（unified/micromark/mdast…）
          // 仅被它们引用时会自动并入 markdown 块，多处共享时走默认共享块
          if (id.includes('/react-markdown/') || id.includes('/remark-gfm/')) {
            return 'markdown';
          }
          if (
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/scheduler/')
          ) {
            return 'react';
          }
          if (id.includes('/node_modules/@tanstack/')) return 'query';
          if (id.includes('/node_modules/framer-motion/')) return 'motion';
          if (id.includes('/node_modules/lucide-react/')) return 'icons';
          if (id.includes('/node_modules/hono/')) return 'hono';
          if (id.includes('/node_modules/zustand/')) return 'zustand';
          if (id.includes('/node_modules/sonner/')) return 'sonner';
          if (id.includes('/node_modules/canvas-confetti/')) return 'confetti';
          return undefined;
        },
      },
    },
  },
});

