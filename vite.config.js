import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const proxyTarget = env.VITE_PROXY_TARGET

  return {
    plugins: [react(), tailwindcss()],
    ...(proxyTarget
      ? {
          server: {
            proxy: {
              '/user': {
                target: proxyTarget,
                changeOrigin: true,
              },
              '/health': {
                target: proxyTarget,
                changeOrigin: true,
              },
            },
          },
        }
      : {}),
  }
})
