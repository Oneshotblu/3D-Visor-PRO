import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// Versione per Android (WebView): stesso visualizzatore, interfaccia dedicata in src/mobile.
// L'uscita finisce negli asset del progetto Android (android/app/src/main/assets/www).
export default defineConfig({
  base: './',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(process.env.VISOR_VERSION_OVERRIDE || process.env.npm_package_version || '1.3.26') },
  clearScreen: false,
  build: {
    outDir: 'android/app/src/main/assets/www',
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: fileURLToPath(new URL('./mobile.html', import.meta.url)) },
  },
});
