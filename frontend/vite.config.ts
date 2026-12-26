import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const stripTelegramScriptPlugin: Plugin = {
  name: 'strip-telegram-web-app-script',
  transformIndexHtml(html) {
    return html.replace(
      /<script\s+src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"\s*><\/script>/i,
      '',
    );
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'android' ? [stripTelegramScriptPlugin] : [])],
  server: { host: '0.0.0.0' },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-query': ['@tanstack/react-query'],
        },
      },
    },
  },
}));
