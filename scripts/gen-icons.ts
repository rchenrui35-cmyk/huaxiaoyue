import fs from 'node:fs'
import path from 'node:path'
import { Resvg } from '@resvg/resvg-js'

const publicDir = path.resolve(process.cwd(), 'public')
fs.mkdirSync(publicDir, { recursive: true })

const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <!-- Answer card body -->
  <rect x="116" y="88" width="280" height="336" rx="26" fill="#ffffff"/>
  <!-- 4 corner OMR markers -->
  <rect x="142" y="114" width="22" height="22" rx="3" fill="#0f172a"/>
  <rect x="348" y="114" width="22" height="22" rx="3" fill="#0f172a"/>
  <rect x="142" y="376" width="22" height="22" rx="3" fill="#0f172a"/>
  <rect x="348" y="376" width="22" height="22" rx="3" fill="#0f172a"/>
  <!-- Bubble rows -->
  <rect x="164" y="168" width="32" height="20" rx="5" fill="#cbd5e1"/>
  <rect x="208" y="168" width="32" height="20" rx="5" fill="#1e293b"/>
  <rect x="252" y="168" width="32" height="20" rx="5" fill="#cbd5e1"/>
  <rect x="296" y="168" width="32" height="20" rx="5" fill="#cbd5e1"/>

  <rect x="164" y="210" width="32" height="20" rx="5" fill="#cbd5e1"/>
  <rect x="208" y="210" width="32" height="20" rx="5" fill="#cbd5e1"/>
  <rect x="252" y="210" width="32" height="20" rx="5" fill="#1e293b"/>
  <rect x="296" y="210" width="32" height="20" rx="5" fill="#cbd5e1"/>

  <rect x="164" y="252" width="32" height="20" rx="5" fill="#1e293b"/>
  <rect x="208" y="252" width="32" height="20" rx="5" fill="#cbd5e1"/>
  <rect x="252" y="252" width="32" height="20" rx="5" fill="#cbd5e1"/>
  <rect x="296" y="252" width="32" height="20" rx="5" fill="#cbd5e1"/>

  <!-- Green check badge -->
  <circle cx="348" cy="330" r="68" fill="#10b981" stroke="#ffffff" stroke-width="12"/>
  <path d="M318 331 L340 353 L380 307" fill="none" stroke="#ffffff" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`

fs.writeFileSync(path.join(publicDir, 'icon.svg'), iconSvg, 'utf-8')

for (const size of [192, 512]) {
  const resvg = new Resvg(iconSvg, {
    fitTo: { mode: 'width', value: size },
  })
  const pngData = resvg.render()
  fs.writeFileSync(path.join(publicDir, `icon-${size}.png`), pngData.asPng())
  console.log(`Generated public/icon-${size}.png`)
}
