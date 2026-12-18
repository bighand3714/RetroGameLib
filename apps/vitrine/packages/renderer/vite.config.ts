import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';

export default defineConfig(() => {
  const apiTarget = process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:8780';
  const devPort = Number(process.env.VITE_DEV_PORT || 5173);
  const previewPort = Number(process.env.VITE_PREVIEW_PORT || 4173);
  const disableHmr = process.env.VITE_DISABLE_HMR === '1';

  const makeProxy = () => ({
    '/api': {
      target: apiTarget,
      changeOrigin: true,
      xfwd: true,
      timeout: 600000,
      proxyTimeout: 600000,
    },
    '/media': {
      target: apiTarget,
      changeOrigin: true,
      xfwd: true,
      timeout: 600000,
      proxyTimeout: 600000,
    },
    '/gamefaqs-cover': {
      target: apiTarget,
      changeOrigin: true,
      xfwd: true,
      timeout: 120000,
      proxyTimeout: 120000,
    },
    '/also-playing-covers': {
      target: apiTarget,
      changeOrigin: true,
      xfwd: true,
      timeout: 120000,
      proxyTimeout: 120000,
    },
    '/account': {
      target: apiTarget,
      changeOrigin: true,
      xfwd: true,
      timeout: 30000,
      proxyTimeout: 30000,
    },
  });

  return {
    plugins: [
      react(),
      {
        name: 'serve-roms-media',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url && req.url.startsWith('/roms/')) {
              const cleanUrl = req.url.split('?')[0];
              const decoded = decodeURIComponent(cleanUrl);
              const filePath = path.resolve(__dirname, '../../../', decoded.replace(/^\//, ''));
              if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                const ext = path.extname(filePath).toLowerCase();
                const mimeTypes: Record<string, string> = {
                  '.png': 'image/png',
                  '.jpg': 'image/jpeg',
                  '.jpeg': 'image/jpeg',
                  '.webp': 'image/webp',
                  '.mp4': 'video/mp4',
                  '.pdf': 'application/pdf',
                };
                res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader('Cache-Control', 'max-age=3600');
                fs.createReadStream(filePath).pipe(res);
                return;
              }
            }
            next();
          });
        },
      },
    ],
    base: './',
    server: {
      host: '0.0.0.0',
      port: devPort,
      strictPort: true,
      cors: true,
      allowedHosts: true,
      hmr: disableHmr ? false : undefined,
      proxy: makeProxy(),
    },
    preview: {
      host: '0.0.0.0',
      port: previewPort,
      strictPort: true,
      cors: true,
      allowedHosts: true,
      proxy: makeProxy(),
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
  };
});
