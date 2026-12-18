import { blobToBase64, hasAndroidShare } from './androidBridge'

const enc = new TextEncoder()

/** 将单个 JPEG 图片封装为精确 A4 尺寸（595.28 × 841.89 pt）的 PDF 1.4 Blob */
export function buildSinglePageJpegPdf(
  jpegBytes: Uint8Array,
  imgW: number,
  imgH: number,
): Blob {
  const chunks: Uint8Array[] = []
  let byteLen = 0
  const pushBytes = (b: Uint8Array) => {
    chunks.push(b)
    byteLen += b.length
  }
  const pushStr = (s: string) => pushBytes(enc.encode(s))

  // PDF 1.4 头 + 4 字节二进制标识
  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]))

  const offsets: number[] = [0]

  // 1: Catalog
  offsets.push(byteLen)
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')

  // 2: Pages
  offsets.push(byteLen)
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n')

  // 3: Page (A4 210mm x 297mm = 595.28 x 841.89 pt)
  offsets.push(byteLen)
  pushStr(
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
  )

  // 4: Image XObject (DCTDecode JPEG)
  offsets.push(byteLen)
  pushStr(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
  )
  pushBytes(jpegBytes)
  pushStr('\nendstream\nendobj\n')

  // 5: Page Content Stream
  const content = 'q\n595.28 0 0 841.89 0 0 cm\n/Im0 Do\nQ\n'
  offsets.push(byteLen)
  pushStr(`5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`)

  // xref
  const xrefOffset = byteLen
  pushStr(`xref\n0 ${offsets.length}\n`)
  pushStr('0000000000 65535 f \n')
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  }
  pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)

  const merged = new Uint8Array(byteLen)
  let pos = 0
  for (const c of chunks) {
    merged.set(c, pos)
    pos += c.length
  }
  return new Blob([merged], { type: 'application/pdf' })
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || ''
  const bin = atob(base64)
  const arr = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
  return arr
}

/** 将 A4 SVG 字符串渲染为高清 JPEG 并打包为标准单页 A4 PDF Blob */
export async function renderA4SvgToPdfBlob(
  svgMarkup: string,
  widthPx = 1654,
  heightPx = 2339,
): Promise<Blob> {
  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('答题卡渲染为图片失败'))
    el.src = dataUri
  })

  const canvas = document.createElement('canvas')
  canvas.width = widthPx
  canvas.height = heightPx
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建画布上下文')

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, widthPx, heightPx)
  ctx.drawImage(img, 0, 0, widthPx, heightPx)

  const jpegBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92),
  )

  let jpegBytes: Uint8Array
  if (jpegBlob) {
    jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer())
  } else {
    jpegBytes = dataUrlToUint8Array(canvas.toDataURL('image/jpeg', 0.92))
  }

  return buildSinglePageJpegPdf(jpegBytes, widthPx, heightPx)
}

/** 优先调起系统原生分享菜单（iPhone 可直接打印/存到文件/发微信），否则触发下载并保留链接 */
export async function shareOrDownloadPdf(
  blob: Blob,
  filename: string,
): Promise<{ method: 'share' | 'download' | 'cancelled'; url: string }> {
  const url = URL.createObjectURL(blob)

  if (hasAndroidShare()) {
    try {
      const base64 = await blobToBase64(blob)
      const ok = window.AndroidNative!.shareFile!(base64, filename, 'application/pdf')
      if (ok) {
        return { method: 'share', url }
      }
    } catch {
      // 回退到浏览器下载
    }
  }

  const file = new File([blob], filename, { type: 'application/pdf' })

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const canShareFiles =
      typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : false
    if (canShareFiles) {
      try {
        await navigator.share({ files: [file], title: filename })
        return { method: 'share', url }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return { method: 'cancelled', url }
        }
        // 非用户取消错误（如桌面/部分环境不支持文件分享），继续走下载兜底
      }
    }
  }

  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  return { method: 'download', url }
}
