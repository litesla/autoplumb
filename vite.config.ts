import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const gscToken = (process.env.VITE_GOOGLE_SITE_VERIFICATION || '').trim().replace(/^google-site-verification=/i, '');
  const googleSiteVerificationPlugin = {
    name: 'google-site-verification-meta',
    transformIndexHtml(html: string) {
      if (!gscToken) return html;
      const safeToken = gscToken.replace(/[^a-zA-Z0-9._-]/g, '');
      if (!safeToken) return html;
      return html.replace(
        '</head>',
        `    <meta name="google-site-verification" content="${safeToken}" />\n  </head>`
      );
    },
  };

  return {
    base: '/',
    plugins: [react(), tailwindcss(), googleSiteVerificationPlugin],
    build: {
      outDir: 'dist',
      rollupOptions: {
        output: {
          manualChunks: {
            vendor: ['react', 'react-dom', 'react-router-dom'],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      allowedHosts: true as const,
      cors: true,
    },
  };
});
