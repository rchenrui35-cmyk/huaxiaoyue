import os from 'node:os'
import { spawn } from 'node:child_process'
import path from 'node:path'
import qrcode from 'qrcode-terminal'

const PORT = 5173

function getPreferredLanUrls() {
  const nets = os.networkInterfaces()
  const candidates = []
  const skipPattern = /vethernet|wsl|hyper-v|docker|vmware|virtualbox|loopback|tun|tap|vpn|clash|wireguard|tailscale/i

  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue
    const isSkipped = skipPattern.test(name)
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue
      let score = 0
      if (!isSkipped) score += 10
      if (/wi-?fi|wlan|无线/i.test(name)) score += 8
      if (addr.address.startsWith('192.168.')) score += 5
      else if (addr.address.startsWith('10.')) score += 3
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr.address)) score += 2
      candidates.push({ name, ip: addr.address, score })
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  return candidates
}

const candidates = getPreferredLanUrls()
const primary = candidates[0]
const lanUrl = primary ? `https://${primary.ip}:${PORT}` : `https://localhost:${PORT}`

console.log('')
console.log('====================================================')
console.log('  花小阅 (QuickOMR) 本地 HTTPS 测试服务即将启动')
console.log('====================================================')
console.log(`  本机访问: https://localhost:${PORT}`)
if (candidates.length > 0) {
  console.log(`  手机访问 (推荐): ${lanUrl}  [${primary.name}]`)
  if (candidates.length > 1) {
    console.log('  其他局域网地址:')
    for (const c of candidates.slice(1)) {
      console.log(`    - https://${c.ip}:${PORT}  [${c.name}]`)
    }
  }
} else {
  console.log('  未检测到局域网 IPv4 地址，请确认电脑已连接 Wi-Fi。')
}
console.log('')
console.log('请用 iPhone 相机扫码（需与电脑连同一个 Wi-Fi）：')
qrcode.generate(lanUrl, { small: true })
console.log('iPhone Safari 首次打开自签名 HTTPS 指引：')
console.log('  1. Safari 提示"此连接非私人连接" -> 点左下角「显示详细信息」')
console.log('  2. 点击「访问此网站」-> 确认即可正常调用后置摄像头！')
console.log('====================================================')
console.log('')

const viteBin = path.resolve(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'vite.cmd' : 'vite',
)

const child = spawn(viteBin, ['--host', '--port', String(PORT)], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})

child.on('exit', (code) => {
  process.exit(code ?? 0)
})
