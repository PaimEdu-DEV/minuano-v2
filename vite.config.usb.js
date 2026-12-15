import { defineConfig } from 'vite';

// Óculos conectado por USB (adb reverse): o óculos acessa http://localhost:5175, que é
// "contexto seguro" para o WebXR → sem HTTPS e sem aviso de certificado.
//   npm run vr:usb   (prepara adb, redireciona a porta e abre o navegador do óculos)
export default defineConfig({
  server: { host: '127.0.0.1', port: 5175, strictPort: true, headers: { 'Permissions-Policy': 'xr-spatial-tracking=(self)' } },
  cacheDir: 'node_modules/.vite-usb',
  optimizeDeps: {
    include: [
      'three',
      'three/addons/utils/BufferGeometryUtils.js',
      'three/addons/environments/RoomEnvironment.js',
      'three/addons/controls/PointerLockControls.js',
      'three/addons/webxr/XRControllerModelFactory.js',
    ],
  },
});
