import { cardSvg } from './cardSvg'
import type { CardSpec } from './layout'
import type { RgbaImage } from './omr'

/** 读取手机拍照/相册图片文件并缩放至合适尺寸（默认最长边 ≤ 1600px），返回 RGBA 与可用于裁切的 Canvas */
export async function imageFileToRgba(
  file: File,
  maxDim = 1600,
): Promise<{ rgba: RgbaImage; canvas: HTMLCanvasElement }> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('无法读取该图片文件'))
      el.src = url
    })
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height))
    const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale))
    const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0, w, h)
    const imgData = ctx.getImageData(0, 0, w, h)
    return {
      rgba: { data: imgData.data, width: w, height: h },
      canvas,
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** 在浏览器中渲染一张带填涂答案的模拟测试答题卡，用于无实物卡时端到端自测 */
export async function renderMockCardCanvas(
  specOrNumQ: number | CardSpec,
  answers: string[],
  seat: number,
  title = '模拟测试卡',
): Promise<{ rgba: RgbaImage; canvas: HTMLCanvasElement }> {
  const svg = cardSvg(specOrNumQ, { title, filled: { answers, seat } }, '960')
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('模拟卡渲染失败'))
      el.src = url
    })
    const w = img.naturalWidth || 960
    const h = img.naturalHeight || 520
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    const imgData = ctx.getImageData(0, 0, w, h)
    return {
      rgba: { data: imgData.data, width: w, height: h },
      canvas,
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}
