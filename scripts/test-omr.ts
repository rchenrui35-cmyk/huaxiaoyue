import assert from 'node:assert/strict'
import { Resvg } from '@resvg/resvg-js'
import { PNG } from 'pngjs'
import { cardSvg } from '../src/lib/cardSvg'
import { OPTIONS, getLayout, type CardSpec } from '../src/lib/layout'
import { computeHomography, projectPoint, recognizeCard, type RgbaImage } from '../src/lib/omr'
import { buildSinglePageJpegPdf } from '../src/lib/pdfExport'

function renderSvgToRgba(svg: string, widthPx = 900): RgbaImage {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: widthPx },
  })
  const rendered = resvg.render()
  const png = PNG.sync.read(rendered.asPng())
  return {
    data: new Uint8Array(png.data),
    width: png.width,
    height: png.height,
  }
}

function rotate180(img: RgbaImage): RgbaImage {
  const { width, height, data } = img
  const out = new Uint8Array(data.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4
      const di = ((height - 1 - y) * width + (width - 1 - x)) * 4
      out[di] = data[si]
      out[di + 1] = data[si + 1]
      out[di + 2] = data[si + 2]
      out[di + 3] = 255
    }
  }
  return { data: out, width, height }
}

/** 透视扭曲并放置到深色桌面背景 */
function perspectiveWarpOnDesk(img: RgbaImage, outW = 1000, outH = 850): RgbaImage {
  const out = new Uint8Array(outW * outH * 4)
  // 深色木纹/桌面背景
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const i = (y * outW + x) * 4
      const grain = ((x * 7 + y * 13) % 18) - 9
      out[i] = Math.max(0, Math.min(255, 58 + grain))
      out[i + 1] = Math.max(0, Math.min(255, 48 + grain))
      out[i + 2] = Math.max(0, Math.min(255, 42 + grain))
      out[i + 3] = 255
    }
  }

  // 目标四边形 (~22° 透视倾斜)
  const dstQuad: [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ] = [
    { x: outW * 0.14, y: outH * 0.1 },
    { x: outW * 0.86, y: outH * 0.16 },
    { x: outW * 0.92, y: outH * 0.84 },
    { x: outW * 0.08, y: outH * 0.78 },
  ]
  const srcQuad: [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ] = [
    { x: 0, y: 0 },
    { x: img.width - 1, y: 0 },
    { x: img.width - 1, y: img.height - 1 },
    { x: 0, y: img.height - 1 },
  ]
  const Hinv = computeHomography(dstQuad, srcQuad)!

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const sp = projectPoint(Hinv, { x, y })
      if (sp.x >= 0 && sp.x < img.width - 1 && sp.y >= 0 && sp.y < img.height - 1) {
        const sx = Math.round(sp.x)
        const sy = Math.round(sp.y)
        const si = (sy * img.width + sx) * 4
        const di = (y * outW + x) * 4
        out[di] = img.data[si]
        out[di + 1] = img.data[si + 1]
        out[di + 2] = img.data[si + 2]
        out[di + 3] = 255
      }
    }
  }
  return { data: out, width: outW, height: outH }
}

/** 模拟强不均匀阴影渐变 + 随机噪点 */
function applyShadowAndNoise(img: RgbaImage): RgbaImage {
  const { width, height, data } = img
  const out = new Uint8Array(data.length)
  let seed = 1337
  const rand = () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      // 从左上 245/255 渐变到右下 115/255
      const t = (x / width) * 0.6 + (y / height) * 0.4
      const factor = (245 - t * 130) / 255
      const noise = (rand() - 0.5) * 22
      for (let c = 0; c < 3; c++) {
        out[i + c] = Math.max(0, Math.min(255, Math.round(data[i + c] * factor + noise)))
      }
      out[i + 3] = 255
    }
  }
  return { data: out, width, height }
}

function makeAnswers(numQ: number, offset = 0): string[] {
  return Array.from({ length: numQ }, (_, i) => OPTIONS[(i * 3 + offset) % 4])
}

let passed = 0
function test(name: string, fn: () => void) {
  const t0 = Date.now()
  fn()
  const dt = Date.now() - t0
  passed++
  console.log(`PASS [${passed}] ${name} (${dt}ms)`)
}

// 1. 正向卡 10, 20, 35, 50 题
for (const [numQ, seat] of [
  [10, 1],
  [20, 15],
  [35, 42],
  [50, 60],
] as const) {
  test(`Upright card numQ=${numQ}, seat=${String(seat).padStart(2, '0')}`, () => {
    const answers = makeAnswers(numQ, seat)
    const svg = cardSvg(numQ, { title: `测验 ${numQ}题`, filled: { answers, seat } })
    const img = renderSvgToRgba(svg, 950)
    const res = recognizeCard(img)
    assert.equal(res.ok, true, res.reason)
    assert.equal(res.numQ, numQ)
    assert.equal(res.seat?.seat, seat)
    assert.equal(res.needsReview, false)
    assert.deepEqual(
      res.questions?.map((q) => q.answer),
      answers,
    )
  })
}

// 2. 倒置 180°
test('180° upside-down card numQ=20, seat=27', () => {
  const answers = makeAnswers(20, 2)
  const svg = cardSvg(20, { filled: { answers, seat: 27 } })
  const img = rotate180(renderSvgToRgba(svg, 900))
  const res = recognizeCard(img)
  assert.equal(res.ok, true, res.reason)
  assert.equal(res.numQ, 20)
  assert.equal(res.seat?.seat, 27)
  assert.equal(res.needsReview, false)
  assert.deepEqual(
    res.questions?.map((q) => q.answer),
    answers,
  )
})

// 3. 透视倾斜 + 深色桌面背景
test('Perspective-warped card on dark desk numQ=25, seat=08', () => {
  const answers = makeAnswers(25, 1)
  const svg = cardSvg(25, { filled: { answers, seat: 8 } })
  const img = perspectiveWarpOnDesk(renderSvgToRgba(svg, 850))
  const res = recognizeCard(img)
  assert.equal(res.ok, true, res.reason)
  assert.equal(res.numQ, 25)
  assert.equal(res.seat?.seat, 8)
  assert.equal(res.needsReview, false)
  assert.deepEqual(
    res.questions?.map((q) => q.answer),
    answers,
  )
})

// 4. 强不均匀阴影渐变 + 噪点
test('Strong uneven shadow gradient + noise numQ=30, seat=39', () => {
  const answers = makeAnswers(30, 3)
  const svg = cardSvg(30, { filled: { answers, seat: 39 } })
  const img = applyShadowAndNoise(perspectiveWarpOnDesk(renderSvgToRgba(svg, 900)))
  const res = recognizeCard(img)
  assert.equal(res.ok, true, res.reason)
  assert.equal(res.numQ, 30)
  assert.equal(res.seat?.seat, 39)
  assert.equal(res.needsReview, false)
  assert.deepEqual(
    res.questions?.map((q) => q.answer),
    answers,
  )
})

// 5. 较浅 2B 铅笔填涂 (#7a7a7a)
test('Light 2B pencil fill (#7a7a7a) numQ=20, seat=12', () => {
  const answers = makeAnswers(20, 0)
  let svg = cardSvg(20, { filled: { answers, seat: 12 } })
  // 仅把填涂气泡颜色从 #222 改为 #7a7a7a（保留说明示例框以外也一样）
  svg = svg.replaceAll('fill="#222"', 'fill="#7a7a7a"')
  const img = applyShadowAndNoise(renderSvgToRgba(svg, 900))
  const res = recognizeCard(img)
  assert.equal(res.ok, true, res.reason)
  assert.equal(res.numQ, 20)
  assert.equal(res.seat?.seat, 12)
  assert.equal(res.needsReview, false)
  assert.deepEqual(
    res.questions?.map((q) => q.answer),
    answers,
  )
})

// 6. 异常检测：漏涂 1 题 + 多涂 1 题 + 座号十位漏涂
test('Anomaly detection: blank question, multi-marked question, missing seat tens', () => {
  const answers = makeAnswers(10, 1)
  answers[2] = '' // 第 3 题漏涂
  let svg = cardSvg(10, { filled: { answers, seat: 5 } })
  // 移除座号十位的 "0" 涂黑矩形（替换为未涂框）
  // 第一个 fill="#222" 是座号十位 0；第 2 个是座号个位 5；第 3 个是填涂说明示例框
  // 简单起见，用正则表达式给第 6 题额外加一个填涂块制造多涂，并去掉第一个涂黑（座号十位）
  let replacedFirst = false
  svg = svg.replace(/<rect x="([^"]+)" y="([^"]+)" width="5" height="3.6" rx="0.8" fill="#222"\/>/g, (m, x, y) => {
    if (!replacedFirst) {
      replacedFirst = true
      return `<rect x="${x}" y="${y}" width="5" height="3.6" rx="0.8" fill="none" stroke="#777" stroke-width="0.25"/>`
    }
    return m
  })
  // 在第 6 题行（y=50）处，如果第 6 题本来没涂 D，在最右侧 D 位（col 1: x=59.5..82）补一个涂黑制造双涂
  // 第 6 题在第 2 列（b=1, r=0, c=1 -> colX=46.5, y=50），四个选项 x = 46.5+13 + k*7.5 = 59.5, 67, 74.5, 82
  const q6Choice = answers[5]
  const extraX = q6Choice === 'A' ? 67 : 59.5
  const extraRect = `<rect x="${extraX - 2.5}" y="${50 - 1.8}" width="5" height="3.6" rx="0.8" fill="#222"/>`
  svg = svg.replace('</svg>', `${extraRect}</svg>`)

  const img = renderSvgToRgba(svg, 900)
  const res = recognizeCard(img)
  assert.equal(res.ok, true, res.reason)
  assert.equal(res.needsReview, true)
  assert.equal(res.seat?.status, 'blank')
  assert.equal(res.questions?.[2].status, 'blank')
  assert.equal(res.questions?.[5].status, 'multi')
})

function horizontalMotionBlur(img: RgbaImage, radius = 2): RgbaImage {
  const { width, height, data } = img
  const out = new Uint8Array(data.length)
  const kSize = radius * 2 + 1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0
      let g = 0
      let b = 0
      for (let dx = -radius; dx <= radius; dx++) {
        const sx = Math.max(0, Math.min(width - 1, x + dx))
        const si = (y * width + sx) * 4
        r += data[si]
        g += data[si + 1]
        b += data[si + 2]
      }
      const di = (y * width + x) * 4
      out[di] = Math.round(r / kSize)
      out[di + 1] = Math.round(g / kSize)
      out[di + 2] = Math.round(b / kSize)
      out[di + 3] = 255
    }
  }
  return { data: out, width, height }
}

test('Hand-shake 5px motion blur on perspective card numQ=20, seat=18', () => {
  const answers = makeAnswers(20, 2)
  const svg = cardSvg(20, { filled: { answers, seat: 18 } })
  const img = horizontalMotionBlur(perspectiveWarpOnDesk(renderSvgToRgba(svg, 900)), 2)
  const res = recognizeCard(img, 20)
  assert.equal(res.ok, true, res.reason)
  assert.equal(res.numQ, 20)
  assert.equal(res.seat?.seat, 18)
  assert.equal(res.needsReview, false)
  assert.deepEqual(
    res.questions?.map((q) => q.answer),
    answers,
  )
})

function makeMixedAnswers(spec: CardSpec, offset = 0): string[] {
  const L = getLayout(spec)
  return L.questions.map((q) => q.options[(q.index * 3 + offset) % q.options.length])
}

// 6b. 混合题型：选择 + 判断(A/B) + 连线(A-E) 正向与 180° 倒置 + 省纸 2-up 校验
test('Mixed card (choice=15, judge=10, match=5) upright & 180° rotated', () => {
  const spec: CardSpec = { choiceCount: 15, judgeCount: 10, matchCount: 5 }
  assert.equal(getLayout(spec).perPage, 2)
  assert.equal(getLayout({ choiceCount: 20, judgeCount: 10, matchCount: 10 }).perPage, 2)
  assert.equal(getLayout({ choiceCount: 10, judgeCount: 5, matchCount: 5 }).perPage, 2)
  const answers = makeMixedAnswers(spec, 1)
  // 确保连线题包含第 5 个选项 E
  answers[25] = 'E'
  answers[29] = 'E'
  const svg = cardSvg(spec, { title: '混合题型测验', filled: { answers, seat: 24 } })
  const upright = renderSvgToRgba(svg, 950)
  for (const img of [upright, rotate180(upright)]) {
    const res = recognizeCard(img, spec)
    assert.equal(res.ok, true, res.reason)
    assert.deepEqual(res.spec, spec)
    assert.equal(res.numQ, 30)
    assert.equal(res.seat?.seat, 24)
    assert.equal(res.needsReview, false)
    assert.deepEqual(
      res.questions?.map((q) => q.answer),
      answers,
    )
  }
})

// 6c. 混合题型抗透视 + 强阴影 + 5px 运动模糊
test('Mixed card perspective + shadow + 5px motion blur (choice=10, judge=6, match=5)', () => {
  const spec: CardSpec = { choiceCount: 10, judgeCount: 6, matchCount: 5 }
  const answers = makeMixedAnswers(spec, 2)
  answers[16] = 'E'
  const svg = cardSvg(spec, { filled: { answers, seat: 33 } })
  const img = horizontalMotionBlur(
    applyShadowAndNoise(perspectiveWarpOnDesk(renderSvgToRgba(svg, 950))),
    2,
  )
  const res = recognizeCard(img, spec)
  assert.equal(res.ok, true, res.reason)
  assert.deepEqual(res.spec, spec)
  assert.equal(res.seat?.seat, 33)
  assert.equal(res.needsReview, false)
  assert.deepEqual(
    res.questions?.map((q) => q.answer),
    answers,
  )
})

// 6d. 混合题型异常检测：判断题双涂 (A+B -> multi)、连线题漏涂 (blank)、E 选项识别
test('Mixed card anomalies: 2-option judge multi-mark (A+B), blank match, option E', () => {
  const spec: CardSpec = { choiceCount: 5, judgeCount: 4, matchCount: 3 }
  const L = getLayout(spec)
  const answers = makeMixedAnswers(spec, 0)
  answers[9] = 'E' // 第 10 题（连线第 1 题）选 E
  answers[11] = '' // 第 12 题（连线第 3 题）漏涂
  let svg = cardSvg(spec, { filled: { answers, seat: 11 } })

  // 给第 6 题（判断题第 1 题，index=5）补涂未选的另一个选项制造 A+B 双涂
  const q6 = L.questions[5]
  const otherIdx = answers[5] === 'A' ? 1 : 0
  const extraBubble = q6.bubbles[otherIdx]
  svg = svg.replace(
    '</svg>',
    `<rect x="${extraBubble.x - 2.5}" y="${extraBubble.y - 1.8}" width="5" height="3.6" rx="0.8" fill="#222"/></svg>`,
  )

  const res = recognizeCard(renderSvgToRgba(svg, 950), spec)
  assert.equal(res.ok, true, res.reason)
  assert.equal(res.needsReview, true)
  assert.equal(res.questions?.[5].status, 'multi')
  assert.equal(res.questions?.[9].answer, 'E')
  assert.equal(res.questions?.[11].status, 'blank')
})

// 7. PDF 生成结构与 xref 字节偏移校验
;(async () => {
  const t0 = Date.now()
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])
  const blob = buildSinglePageJpegPdf(fakeJpeg, 1654, 2339)
  const buf = Buffer.from(await blob.arrayBuffer())
  const text = buf.toString('latin1')
  assert.ok(text.startsWith('%PDF-1.4\n'))
  assert.ok(text.includes('/MediaBox [0 0 595.28 841.89]'))
  assert.ok(text.includes('/Width 1654 /Height 2339'))
  assert.ok(text.endsWith('%%EOF\n'))

  const m = text.match(/startxref\n(\d+)\n%%EOF\n$/)
  assert.ok(m, 'startxref present')
  const xrefPos = Number(m[1])
  assert.equal(text.slice(xrefPos, xrefPos + 4), 'xref')

  // lines[0]='xref', lines[1]='0 6', lines[2]=obj 0, lines[3..7]=obj 1..5
  const lines = text.slice(xrefPos).split('\n')
  for (let i = 1; i <= 5; i++) {
    const entry = lines[2 + i]
    assert.equal(entry.length, 19)
    const objOff = Number(entry.slice(0, 10))
    assert.ok(text.slice(objOff).startsWith(`${i} 0 obj\n`), `object ${i} offset mismatch`)
  }
  passed++
  console.log(`PASS [${passed}] PDF 1.4 single-page A4 builder produces valid xref and trailer (${Date.now() - t0}ms)`)
  console.log(`\nAll ${passed} OMR & PDF tests passed!`)
})()
