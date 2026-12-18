import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { defineConfig, type Plugin } from 'vite'

function getLanIps(): string[] {
  const nets = os.networkInterfaces()
  const urls: string[] = []
  const skipPattern = /vethernet|wsl|hyper-v|docker|vmware|virtualbox|loopback|tun|tap|vpn|clash|wireguard|tailscale/i
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs || skipPattern.test(name)) continue
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        urls.push(addr.address)
      }
    }
  }
  return urls
}

function lanAndSwPlugin(): Plugin {
  let outDir = 'dist'
  return {
    name: 'lan-and-sw',
    configResolved(config) {
      outDir = config.build.outDir
    },
    configureServer(server) {
      server.middlewares.use('/__lan', (_req, res) => {
        const port = server.config.server.port || 5173
        const ips = getLanIps()
        const urls = ips.map((ip) => `https://${ip}:${port}`)
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ urls }))
      })
    },
    writeBundle(_options, bundle) {
      const swPath = path.resolve(outDir, 'sw.js')
      if (!fs.existsSync(swPath)) return
      const precache = [
        './',
        './index.html',
        './manifest.webmanifest',
        './icon-192.png',
        './icon-512.png',
      ]
      for (const fileName of Object.keys(bundle)) {
        if (fileName === 'sw.js' || fileName.endsWith('.map')) continue
        precache.push(`./${fileName.replace(/^\.?\//, '')}`)
      }
      const unique = Array.from(new Set(precache))
      let code = fs.readFileSync(swPath, 'utf-8')
      code = code
        .replace('__CACHE_VERSION__', String(Date.now()))
        .replace('["__PRECACHE_URLS__"]', JSON.stringify(unique))
      fs.writeFileSync(swPath, code, 'utf-8')
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), ...(process.env.NO_SSL === '1' ? [] : [basicSsl()]), lanAndSwPlugin()],
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 4173,
  },
})
