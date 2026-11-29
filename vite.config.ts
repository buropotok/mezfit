import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const { VITE_DISCUSSION_BROWSER_MEDIA_ENABLED } = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'mezfit-browser-media-release',
        transformIndexHtml: (_html, context) => context.path === '/index.html' ? [{
          tag: 'meta',
          attrs: {
            name: 'mezfit-browser-discussion-media',
            content: String(VITE_DISCUSSION_BROWSER_MEDIA_ENABLED === 'true'),
          },
          injectTo: 'head' as const,
        }] : [],
      },
    ],
    input: ['index.html', 'ui-kit.html', 'ui-kit-day-schedule.html'],
  };
});
