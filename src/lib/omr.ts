import {
  BAR_CELLS,
  BAR_PITCH,
  BAR_X0,
  BAR2_CELLS,
  BAR2_X0,
  FRAME_W,
  decodeBarBits,
  decodeBarV2Bits,
  getLayout,
  normalizeSpec,
  specEquals,
  type CardSpec,
  type Pt,
  type QuestionType,
} from './layout'

export type BubbleStatus = 'ok' | 'blank' | 'multi' | 'low'

export interface RgbaImage {
  data: Uint8ClampedArray | Uint8Array
  width: number
  height: number
}

export interface OmrQuestionResult {
  num: number
  type: QuestionType
  options: readonly string[]
  answer: string
  status: BubbleStatus
  fills: number[]
  centerPx: Pt[]
}

export interface OmrSeatResult {
  seat: number | null
  tens: number | null
  units: number | null
  status: BubbleStatus
  tensPx: Pt[]
  unitsPx: Pt[]
}

export interface OmrResult {
  ok: boolean
  reason?: string
  numQ: number
  spec?: CardSpec
  corners?: [Pt, Pt, Pt, Pt] // TL, TR, BR, BL in full-res pixel coords
  homography?: number[] // 3x3 matrix mapping card mm -> full-res px
  seat?: OmrSeatResult
  questions?: OmrQuestionResult[]
  needsReview: boolean
  /** 诊断指标（供实拍端判断对焦清晰度与环境亮度） */
  barGap?: number
  contrast?: number
  avgLuma?: number
}

interface BlobCandidate {
  cx: number
  cy: number
  area: number
  bw: number
  bh: number
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8
  const M = A.map((row, i) => [...row, b[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    let best = Math.abs(M[col][col])
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col])
      if (v > best) {
        best = v
        pivot = r
      }
    }
    if (best < 1e-9) return null
    if (pivot !== col) {
      const tmp = M[col]
      M[col] = M[pivot]
      M[pivot] = tmp
    }
    const div = M[col][col]
    for (let j = col; j <= n; j++) M[col][j] /= div
    for (let r = 0; r < n; r++) {
      if (r === col) continue
      const f = M[r][col]
      if (Math.abs(f) < 1e-12) continue
      for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j]
    }
  }
  return M.map((row) => row[n])
}

/** 求解单应矩阵 H: src[i] -> dst[i] (4 对点)，返回行优先 9 元素矩阵 [h0..h7, 1] */
export function computeHomography(src: [Pt, Pt, Pt, Pt], dst: [Pt, Pt, Pt, Pt]): number[] | null {
  const A: number[][] = []
  const b: number[] = []
  for (let i = 0; i < 4; i++) {
    const { x: sx, y: sy } = src[i]
    const { x: dx, y: dy } = dst[i]
    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy])
    b.push(dx)
    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy])
    b.push(dy)
  }
  const sol = solveLinear8(A, b)
  if (!sol) return null
  return [...sol, 1]
}

export function projectPoint(H: number[], p: Pt): Pt {
  const w = H[6] * p.x + H[7] * p.y + H[8]
  if (Math.abs(w) < 1e-8) return { x: 0, y: 0 }
  return {
    x: (H[0] * p.x + H[1] * p.y + H[2]) / w,
    y: (H[3] * p.x + H[4] * p.y + H[5]) / w,
  }
}

function sampleGrayBilinear(gray: Uint8Array, w: number, h: number, x: number, y: number): number {
  const cx = clamp(x, 0, w - 1)
  const cy = clamp(y, 0, h - 1)
  const x0 = Math.floor(cx)
  const y0 = Math.floor(cy)
  const x1 = Math.min(w - 1, x0 + 1)
  const y1 = Math.min(h - 1, y0 + 1)
  const fx = cx - x0
  const fy = cy - y0
  const v00 = gray[y0 * w + x0]
  const v10 = gray[y0 * w + x1]
  const v01 = gray[y1 * w + x0]
  const v11 = gray[y1 * w + x1]
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy
}

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function toFullGray(img: RgbaImage): Uint8Array {
  const { data, width, height } = img
  const len = width * height
  const gray = new Uint8Array(len)
  for (let i = 0, p = 0; i < len; i++, p += 4) {
    gray[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2]) >> 8
  }
  return gray
}

function downscaleGray(
  gray: Uint8Array,
  w: number,
  h: number,
  maxDim = 640,
): { small: Uint8Array; sw: number; sh: number; scale: number } {
  const scale = Math.min(1, maxDim / Math.max(w, h))
  const sw = Math.max(1, Math.round(w * scale))
  const sh = Math.max(1, Math.round(h * scale))
  if (scale >= 0.999) {
    return { small: gray, sw: w, sh: h, scale: 1 }
  }
  const small = new Uint8Array(sw * sh)
  const invScale = 1 / scale
  for (let y = 0; y < sh; y++) {
    const sy = Math.min(h - 1, (y + 0.5) * invScale)
    const y0 = Math.max(0, Math.floor(sy - 0.5))
    const y1 = Math.min(h - 1, Math.ceil(sy + 0.5))
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(w - 1, (x + 0.5) * invScale)
      const x0 = Math.max(0, Math.floor(sx - 0.5))
      const x1 = Math.min(w - 1, Math.ceil(sx + 0.5))
      let sum = 0
      let cnt = 0
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w
        for (let xx = x0; xx <= x1; xx++) {
          sum += gray[row + xx]
          cnt++
        }
      }
      small[y * sw + x] = (sum / cnt) | 0
    }
  }
  return { small, sw, sh, scale }
}

function findMarkerBlobs(small: Uint8Array, sw: number, sh: number): BlobCandidate[] {
  const stride = sw + 1
  const integral = new Int32Array(stride * (sh + 1))
  for (let y = 0; y < sh; y++) {
    let rowSum = 0
    const sRow = y * sw
    const iPrev = y * stride
    const iCurr = (y + 1) * stride
    for (let x = 0; x < sw; x++) {
      rowSum += small[sRow + x]
      integral[iCurr + x + 1] = integral[iPrev + x + 1] + rowSum
    }
  }

  // 大窗口 Bradley 自适应阈值，避免实心定位块内部被腐蚀
  const radius = Math.max(24, Math.round(Math.max(sw, sh) / 14))
  const mask = new Uint8Array(sw * sh)
  for (let y = 0; y < sh; y++) {
    const y0 = Math.max(0, y - radius)
    const y1 = Math.min(sh - 1, y + radius)
    const sRow = y * sw
    for (let x = 0; x < sw; x++) {
      const x0 = Math.max(0, x - radius)
      const x1 = Math.min(sw - 1, x + radius)
      const count = (x1 - x0 + 1) * (y1 - y0 + 1)
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)] -
        integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0]
      if (small[sRow + x] * count < sum * 0.78) {
        mask[sRow + x] = 1
      }
    }
  }

  // 4-连通区域提取
  const visited = new Uint8Array(sw * sh)
  const queue = new Int32Array(sw * sh)
  const candidates: BlobCandidate[] = []
  const maxDimAllowed = Math.max(sw, sh) * 0.16

  for (let start = 0; start < sw * sh; start++) {
    if (mask[start] === 0 || visited[start] === 1) continue
    let head = 0
    let tail = 0
    queue[tail++] = start
    visited[start] = 1

    let area = 0
    let sumX = 0
    let sumY = 0
    let sumVal = 0
    let minX = sw
    let maxX = 0
    let minY = sh
    let maxY = 0

    while (head < tail) {
      const idx = queue[head++]
      const x = idx % sw
      const y = (idx - x) / sw
      area++
      sumX += x
      sumY += y
      sumVal += small[idx]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y

      if (x > 0) {
        const n = idx - 1
        if (mask[n] && !visited[n]) {
          visited[n] = 1
          queue[tail++] = n
        }
      }
      if (x + 1 < sw) {
        const n = idx + 1
        if (mask[n] && !visited[n]) {
          visited[n] = 1
          queue[tail++] = n
        }
      }
      if (y > 0) {
        const n = idx - sw
        if (mask[n] && !visited[n]) {
          visited[n] = 1
          queue[tail++] = n
        }
      }
      if (y + 1 < sh) {
        const n = idx + sw
        if (mask[n] && !visited[n]) {
          visited[n] = 1
          queue[tail++] = n
        }
      }
    }

    const bw = maxX - minX + 1
    const bh = maxY - minY + 1
    if (bw < 5 || bh < 5) continue
    if (bw > maxDimAllowed || bh > maxDimAllowed) continue
    const ratio = bw / bh
    if (ratio < 0.45 || ratio > 2.2) continue
    const fillRatio = area / (bw * bh)
    if (fillRatio < 0.45) continue

    const blobMean = sumVal / area
    if (blobMean > 155) continue

    // 检查定位块外围白纸环对比度（取外环像素 75% 分位，容忍靠近深色桌面边缘）
    const pad = Math.max(3, Math.round(Math.max(bw, bh) * 0.45))
    const rx0 = Math.max(0, minX - pad)
    const rx1 = Math.min(sw - 1, maxX + pad)
    const ry0 = Math.max(0, minY - pad)
    const ry1 = Math.min(sh - 1, maxY + pad)
    const ringVals: number[] = []
    for (let yy = ry0; yy <= ry1; yy++) {
      for (let xx = rx0; xx <= rx1; xx++) {
        if (xx >= minX - 1 && xx <= maxX + 1 && yy >= minY - 1 && yy <= maxY + 1) continue
        ringVals.push(small[yy * sw + xx])
      }
    }
    if (ringVals.length < 8) continue
    ringVals.sort((a, b) => a - b)
    const ringP75 = ringVals[Math.floor(ringVals.length * 0.75)]
    if (ringP75 - blobMean < 22) continue

    candidates.push({
      cx: sumX / area + 0.5,
      cy: sumY / area + 0.5,
      area,
      bw,
      bh,
    })
  }

  candidates.sort((a, b) => b.area - a.area)
  return candidates.slice(0, 16)
}

function orderQuadClockwise(pts: [Pt, Pt, Pt, Pt]): [Pt, Pt, Pt, Pt] {
  const mx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4
  const my = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4
  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - my, a.x - mx) - Math.atan2(b.y - my, b.x - mx))
  return [sorted[0], sorted[1], sorted[2], sorted[3]]
}

function isConvexAndValidQuad(q: [Pt, Pt, Pt, Pt], sw: number, sh: number, avgMarkerSide: number): boolean {
  let sign = 0
  for (let i = 0; i < 4; i++) {
    const a = q[i]
    const b = q[(i + 1) % 4]
    const c = q[(i + 2) % 4]
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)
    if (Math.abs(cross) < 1e-3) return false
    const s = cross > 0 ? 1 : -1
    if (sign === 0) sign = s
    else if (sign !== s) return false
  }
  // 面积
  let area2 = 0
  for (let i = 0; i < 4; i++) {
    const a = q[i]
    const b = q[(i + 1) % 4]
    area2 += a.x * b.y - b.x * a.y
  }
  const area = Math.abs(area2) * 0.5
  if (area < 0.04 * sw * sh) return false

  const d01 = dist(q[0], q[1])
  const d12 = dist(q[1], q[2])
  const d23 = dist(q[2], q[3])
  const d30 = dist(q[3], q[0])
  const r0 = d01 / Math.max(1, d23)
  const r1 = d12 / Math.max(1, d30)
  if (r0 < 0.45 || r0 > 2.2 || r1 < 0.45 || r1 > 2.2) return false

  const maxSide = Math.max(d01, d12, d23, d30)
  const minSide = Math.min(d01, d12, d23, d30)
  if (maxSide / avgMarkerSide < 7 || maxSide / avgMarkerSide > 52) return false
  if (minSide / avgMarkerSide < 3.5 || minSide / avgMarkerSide > 42) return false

  return true
}

function refineCornerCentroid(
  fullGray: Uint8Array,
  w: number,
  h: number,
  approx: Pt,
  approxRadius: number,
): Pt {
  const r = Math.max(4, Math.round(approxRadius))
  let cx = approx.x
  let cy = approx.y
  for (let pass = 0; pass < 2; pass++) {
    const x0 = Math.max(0, Math.floor(cx - r))
    const x1 = Math.min(w - 1, Math.ceil(cx + r))
    const y0 = Math.max(0, Math.floor(cy - r))
    const y1 = Math.min(h - 1, Math.ceil(cy + r))
    let minV = 255
    let maxV = 0
    for (let y = y0; y <= y1; y++) {
      const row = y * w
      for (let x = x0; x <= x1; x++) {
        const v = fullGray[row + x]
        if (v < minV) minV = v
        if (v > maxV) maxV = v
      }
    }
    if (maxV - minV < 20) break
    const thresh = (minV + maxV) * 0.5
    let sumW = 0
    let sumX = 0
    let sumY = 0
    for (let y = y0; y <= y1; y++) {
      const row = y * w
      for (let x = x0; x <= x1; x++) {
        const v = fullGray[row + x]
        if (v < thresh) {
          const wt = thresh - v
          sumW += wt
          sumX += (x + 0.5) * wt
          sumY += (y + 0.5) * wt
        }
      }
    }
    if (sumW > 0) {
      cx = sumX / sumW
      cy = sumY / sumW
    }
  }
  return { x: cx, y: cy }
}

function sampleBarCells(
  fullGray: Uint8Array,
  w: number,
  h: number,
  H_unit: number[],
  x0Mm: number,
  count: number,
): number[] | null {
  const cellMeans: number[] = []
  const du = 0.004
  const dv = 0.008
  for (let i = 0; i < count; i++) {
    const u = (x0Mm + i * BAR_PITCH) / FRAME_W
    let sum = 0
    let cnt = 0
    for (const ou of [-du, 0, du]) {
      for (const ov of [-dv, 0, dv]) {
        const p = projectPoint(H_unit, { x: u + ou, y: ov })
        if (p.x < 0 || p.x >= w || p.y < 0 || p.y >= h) continue
        sum += sampleGrayBilinear(fullGray, w, h, p.x, p.y)
        cnt++
      }
    }
    if (cnt === 0) return null
    cellMeans.push(sum / cnt)
  }
  return cellMeans
}

function decodeTopBarFromQuad(
  fullGray: Uint8Array,
  w: number,
  h: number,
  quad: [Pt, Pt, Pt, Pt],
): { spec: CardSpec; numQ: number; gap: number; H_unit: number[] } | null {
  const unitSrc: [Pt, Pt, Pt, Pt] = [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ]
  const H_unit = computeHomography(unitSrc, quad)
  if (!H_unit) return null

  let spec: CardSpec | null = null
  let gap = 0

  // 1. 尝试 v1（17 格纯选择题：恒定 10 黑 7 白）
  const v1Means = sampleBarCells(fullGray, w, h, H_unit, BAR_X0, BAR_CELLS)
  if (v1Means) {
    const sorted = [...v1Means].sort((a, b) => a - b)
    const v1Gap = sorted[10] - sorted[9]
    if (v1Gap >= 14) {
      const thresh = (sorted[9] + sorted[10]) * 0.5
      const numQ = decodeBarBits(v1Means.map((v) => (v < thresh ? 1 : 0)))
      if (numQ != null) {
        spec = { choiceCount: numQ, judgeCount: 0, matchCount: 0 }
        gap = v1Gap
      }
    }
  }

  // 2. 尝试 v2（27 格混合题型：至少 4 黑 2 白，最大类间跳跃为阈值）
  if (!spec) {
    const v2Means = sampleBarCells(fullGray, w, h, H_unit, BAR2_X0, BAR2_CELLS)
    if (v2Means) {
      const sorted = [...v2Means].sort((a, b) => a - b)
      let bestK = -1
      let bestGap = 0
      for (let k = 3; k <= BAR2_CELLS - 3; k++) {
        const g = sorted[k + 1] - sorted[k]
        if (g > bestGap) {
          bestGap = g
          bestK = k
        }
      }
      if (bestK >= 3 && bestGap >= 14) {
        const thresh = (sorted[bestK] + sorted[bestK + 1]) * 0.5
        const decoded = decodeBarV2Bits(v2Means.map((v) => (v < thresh ? 1 : 0)))
        if (decoded) {
          spec = decoded
          gap = bestGap
        }
      }
    }
  }

  if (!spec) return null

  // 校验四边长宽比是否符合该卡型的物理尺寸
  const L = getLayout(spec)
  const expectedRatio = FRAME_W / L.frameH
  const avgW = (dist(quad[0], quad[1]) + dist(quad[3], quad[2])) * 0.5
  const avgH = (dist(quad[0], quad[3]) + dist(quad[1], quad[2])) * 0.5
  const actualRatio = avgW / Math.max(1, avgH)
  if (actualRatio < expectedRatio * 0.5 || actualRatio > expectedRatio * 2.0) {
    return null
  }

  return { spec, numQ: L.numQ, gap, H_unit }
}

function median(arr: number[]): number {
  if (arr.length === 0) return 0
  const s = [...arr].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) * 0.5
}

function sampleBubbleRow(
  pts: Pt[],
  H: number[],
  fullGray: Uint8Array,
  w: number,
  h: number,
  getInk: (p: Pt) => number,
): {
  selectedIndex: number | null
  status: BubbleStatus
  fills: number[]
  centerPx: Pt[]
  contrasts: number[]
} {
  const fills: number[] = []
  const deltas: number[] = []
  const contrasts: number[] = []
  const centerPx: Pt[] = []

  for (const p of pts) {
    centerPx.push(projectPoint(H, p))

    // 1. 采样气泡内部 5x4 网格（适度内缩，远离外框线与轻微纸面弯曲错位）
    const innerVals: number[] = []
    for (let iy = 0; iy < 4; iy++) {
      const dy = -1.0 + (2.0 * iy) / 3
      for (let ix = 0; ix < 5; ix++) {
        const dx = -1.5 + (3.0 * ix) / 4
        const px = projectPoint(H, { x: p.x + dx, y: p.y + dy })
        innerVals.push(sampleGrayBilinear(fullGray, w, h, px.x, px.y))
      }
    }
    innerVals.sort((a, b) => a - b)
    // 截尾均值：去掉最暗 15%（抑制气泡中央印刷字母笔画干扰）和最亮 15%
    const lo = Math.floor(innerVals.length * 0.15)
    const hi = Math.ceil(innerVals.length * 0.85)
    let sumInner = 0
    for (let k = lo; k < hi; k++) sumInner += innerVals[k]
    const meanInner = sumInner / Math.max(1, hi - lo)

    // 2. 采样气泡上下白纸区（y ± 2.9mm）计算局部白纸亮度，抗强光影渐变
    const bgVals: number[] = []
    for (const dy of [-2.9, 2.9]) {
      for (const dx of [-2.4, -0.8, 0.8, 2.4]) {
        const px = projectPoint(H, { x: p.x + dx, y: p.y + dy })
        if (px.x >= 0 && px.x < w && px.y >= 0 && px.y < h) {
          bgVals.push(sampleGrayBilinear(fullGray, w, h, px.x, px.y))
        }
      }
    }
    bgVals.sort((a, b) => a - b)
    const paperBg = bgVals.length > 0 ? bgVals[Math.floor(bgVals.length * 0.8)] : 240

    const localInk = getInk(p)
    const contrast = Math.max(0, paperBg - localInk)
    contrasts.push(contrast)
    const denom = Math.max(35, contrast)
    const rawDelta = Math.max(0, paperBg - meanInner)
    const fill = clamp(rawDelta / denom, 0, 1)
    fills.push(fill)
    deltas.push(rawDelta)
  }

  const indexed = fills.map((f, idx) => ({ f, idx })).sort((a, b) => b.f - a.f)
  const best = indexed[0]
  const second = indexed[1] ?? { f: 0, idx: -1 }
  const restMedian = median(indexed.slice(1).map((x) => x.f))
  const bestRel = best.f - restMedian
  const secondRel = second.f - restMedian
  const bestDelta = deltas[best.idx] ?? 0
  const secondDelta = second.idx >= 0 ? (deltas[second.idx] ?? 0) : 0

  let status: BubbleStatus = 'ok'
  let selectedIndex: number | null = best.idx

  const isTwoOpt = fills.length === 2
  const isMulti = isTwoOpt
    ? second.f >= 0.3 && second.f >= best.f * 0.6
    : second.f >= 0.27 && secondRel >= 0.16 && second.f >= best.f * 0.58
  const isAmbiguousTie =
    best.f >= 0.2 && second.f >= best.f * 0.68 && best.f - second.f < 0.08
  const isBlank =
    best.f < 0.18 ||
    (best.f < 0.27 && (bestRel < 0.12 || best.f - second.f < 0.09)) ||
    (best.f < 0.3 && bestDelta - secondDelta < 9)

  if (isBlank) {
    status = 'blank'
    selectedIndex = null
  } else if (isMulti || isAmbiguousTie) {
    status = 'multi'
    selectedIndex = null
  } else if (best.f < 0.36 || best.f - second.f < 0.13) {
    status = 'low'
  }

  return { selectedIndex, status, fills, centerPx, contrasts }
}

/** 识别单张答题卡图像 */
export function recognizeCard(img: RgbaImage, expected?: number | CardSpec): OmrResult {
  const expectedSpec = expected != null ? normalizeSpec(expected) : undefined
  const expectedTotal = expectedSpec
    ? expectedSpec.choiceCount + expectedSpec.judgeCount + expectedSpec.matchCount
    : 0

  const { width, height } = img
  if (width < 80 || height < 80) {
    return { ok: false, reason: '图像分辨率过低', numQ: expectedTotal, needsReview: true }
  }

  const fullGray = toFullGray(img)
  const { small, sw, sh, scale } = downscaleGray(fullGray, width, height, 480)
  let lumaSum = 0
  for (let i = 0; i < small.length; i++) lumaSum += small[i]
  const avgLuma = Math.round(lumaSum / Math.max(1, small.length))

  const blobs = findMarkerBlobs(small, sw, sh)

  if (blobs.length < 4) {
    return {
      ok: false,
      reason: `未检测到完整的四个四角黑块（仅找到 ${blobs.length} 个）`,
      numQ: expectedTotal,
      needsReview: true,
      avgLuma,
    }
  }

  let bestMatch: {
    corners: [Pt, Pt, Pt, Pt]
    spec: CardSpec
    numQ: number
    gap: number
    area: number
  } | null = null

  const n = blobs.length
  const invScale = 1 / scale

  quadSearch: for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        for (let m = k + 1; m < n; m++) {
          const b0 = blobs[i]
          const b1 = blobs[j]
          const b2 = blobs[k]
          const b3 = blobs[m]
          const avgMarkerSide =
            (Math.sqrt(b0.area) + Math.sqrt(b1.area) + Math.sqrt(b2.area) + Math.sqrt(b3.area)) * 0.25

          const smallQuad = orderQuadClockwise([
            { x: b0.cx, y: b0.cy },
            { x: b1.cx, y: b1.cy },
            { x: b2.cx, y: b2.cy },
            { x: b3.cx, y: b3.cy },
          ])

          if (!isConvexAndValidQuad(smallQuad, sw, sh, avgMarkerSide)) continue

          const approxRadius = avgMarkerSide * invScale * 0.9
          const fullQuad: [Pt, Pt, Pt, Pt] = [
            refineCornerCentroid(fullGray, width, height, { x: smallQuad[0].x * invScale, y: smallQuad[0].y * invScale }, approxRadius),
            refineCornerCentroid(fullGray, width, height, { x: smallQuad[1].x * invScale, y: smallQuad[1].y * invScale }, approxRadius),
            refineCornerCentroid(fullGray, width, height, { x: smallQuad[2].x * invScale, y: smallQuad[2].y * invScale }, approxRadius),
            refineCornerCentroid(fullGray, width, height, { x: smallQuad[3].x * invScale, y: smallQuad[3].y * invScale }, approxRadius),
          ]

          for (let rot = 0; rot < 4; rot++) {
            const rotated: [Pt, Pt, Pt, Pt] = [
              fullQuad[rot],
              fullQuad[(rot + 1) % 4],
              fullQuad[(rot + 2) % 4],
              fullQuad[(rot + 3) % 4],
            ]
            const decoded = decodeTopBarFromQuad(fullGray, width, height, rotated)
            if (!decoded) continue

            const quadArea =
              Math.abs(
                (rotated[0].x * rotated[1].y - rotated[1].x * rotated[0].y) +
                  (rotated[1].x * rotated[2].y - rotated[2].x * rotated[1].y) +
                  (rotated[2].x * rotated[3].y - rotated[3].x * rotated[2].y) +
                  (rotated[3].x * rotated[0].y - rotated[0].x * rotated[3].y),
              ) * 0.5

            if (
              !bestMatch ||
              decoded.gap > bestMatch.gap + 8 ||
              (Math.abs(decoded.gap - bestMatch.gap) <= 8 && quadArea > bestMatch.area)
            ) {
              bestMatch = {
                corners: rotated,
                spec: decoded.spec,
                numQ: decoded.numQ,
                gap: decoded.gap,
                area: quadArea,
              }
            }

            // 命中高对比度编码条且与预期题型一致时提前结束，大幅提速
            if (decoded.gap >= 50 && (!expectedSpec || specEquals(decoded.spec, expectedSpec))) {
              break quadSearch
            }
          }
        }
      }
    }
  }

  if (!bestMatch) {
    return {
      ok: false,
      reason: '未能识别顶部编码条，请保持四角黑块清晰入框',
      numQ: expectedTotal,
      needsReview: true,
      avgLuma,
    }
  }

  const { corners, spec, numQ } = bestMatch
  const L = getLayout(spec)
  const srcMm: [Pt, Pt, Pt, Pt] = [
    { x: 0, y: 0 },
    { x: FRAME_W, y: 0 },
    { x: FRAME_W, y: L.frameH },
    { x: 0, y: L.frameH },
  ]
  const H = computeHomography(srcMm, corners)
  if (!H) {
    return { ok: false, reason: '透视变换求解失败', numQ, spec, needsReview: true, avgLuma }
  }

  // 分别采样 4 个定位块内部黑墨灰度并双线性插值，抑制单侧阴影/角落反光带来的基准漂移
  const rawCornerInks = srcMm.map((c) => {
    const s: number[] = []
    for (const dy of [-1.5, 0, 1.5]) {
      for (const dx of [-1.5, 0, 1.5]) {
        const px = projectPoint(H, { x: c.x + dx, y: c.y + dy })
        s.push(sampleGrayBilinear(fullGray, width, height, px.x, px.y))
      }
    }
    s.sort((a, b) => a - b)
    return s[Math.floor(s.length * 0.35)]
  })
  const minCornerInk = Math.min(...rawCornerInks)
  const cornerInks = rawCornerInks.map((v) => Math.min(v, minCornerInk + 40))
  const getInkAt = (p: Pt): number => {
    const u = clamp(p.x / FRAME_W, 0, 1)
    const v = clamp(p.y / Math.max(1, L.frameH), 0, 1)
    const top = cornerInks[0] * (1 - u) + cornerInks[1] * u
    const bot = cornerInks[3] * (1 - u) + cornerInks[2] * u
    return top * (1 - v) + bot * v
  }

  // 识别座号
  const tensRes = sampleBubbleRow(L.seatTens, H, fullGray, width, height, getInkAt)
  const unitsRes = sampleBubbleRow(L.seatUnits, H, fullGray, width, height, getInkAt)
  let seatNum: number | null = null
  let seatStatus: BubbleStatus = 'ok'

  if (tensRes.selectedIndex != null && unitsRes.selectedIndex != null) {
    seatNum = tensRes.selectedIndex * 10 + unitsRes.selectedIndex
    if (seatNum === 0 || seatNum > 60) {
      seatStatus = 'blank'
    } else if (tensRes.status === 'low' || unitsRes.status === 'low') {
      seatStatus = 'low'
    }
  } else {
    seatStatus = tensRes.status === 'multi' || unitsRes.status === 'multi' ? 'multi' : 'blank'
  }

  const seat: OmrSeatResult = {
    seat: seatNum,
    tens: tensRes.selectedIndex,
    units: unitsRes.selectedIndex,
    status: seatStatus,
    tensPx: tensRes.centerPx,
    unitsPx: unitsRes.centerPx,
  }

  // 识别各题（支持选择 4 项 / 判断 2 项 / 连线 5 项）
  // 涂得轻（low）只要唯一识别出选项就直接计分；仅座号无效、空白（blank）或多涂（multi）需人工确认
  let needsReview =
    seat.seat == null ||
    seat.seat < 1 ||
    seat.seat > 60 ||
    seat.status === 'blank' ||
    seat.status === 'multi'
  const allContrasts: number[] = [...tensRes.contrasts, ...unitsRes.contrasts]
  const questions: OmrQuestionResult[] = L.questions.map((q) => {
    const r = sampleBubbleRow(q.bubbles, H, fullGray, width, height, getInkAt)
    allContrasts.push(...r.contrasts)
    if (r.status === 'blank' || r.status === 'multi') needsReview = true
    return {
      num: q.num,
      type: q.type,
      options: q.options,
      answer: r.selectedIndex != null ? q.options[r.selectedIndex] : '',
      status: r.status,
      fills: r.fills,
      centerPx: r.centerPx,
    }
  })

  if (expectedSpec && !specEquals(spec, expectedSpec)) {
    needsReview = true
  }

  return {
    ok: true,
    numQ,
    spec,
    corners,
    homography: H,
    seat,
    questions,
    needsReview,
    barGap: Math.round(bestMatch.gap),
    contrast: Math.round(median(allContrasts)),
    avgLuma,
  }
}

/** 直接从已有 RGBA 图像零拷贝拉平并导出紧凑 JPEG 缩略图 DataURL，避免在 iOS 上二次读回 GPU 像素 */
export function warpRgbaToDataUrl(
  img: RgbaImage,
  H: number[],
  specOrNumQ: number | CardSpec,
  outWidth = 300,
): string {
  const { data: srcData, width: srcW, height: srcH } = img
  if (!srcW || !srcH) return ''
  const L = getLayout(specOrNumQ)
  const padX = 12
  const padY = 10
  const totalW = FRAME_W + padX * 2
  const totalH = L.frameH + padY * 2
  const outHeight = Math.round((outWidth * totalH) / totalW)

  const outCanvas = document.createElement('canvas')
  outCanvas.width = outWidth
  outCanvas.height = outHeight
  const octx = outCanvas.getContext('2d')
  if (!octx) return ''
  const outImg = octx.createImageData(outWidth, outHeight)
  const dst = outImg.data

  for (let y = 0; y < outHeight; y++) {
    const mmY = (y / outHeight) * totalH - padY
    for (let x = 0; x < outWidth; x++) {
      const mmX = (x / outWidth) * totalW - padX
      const p = projectPoint(H, { x: mmX, y: mmY })
      const sx = clamp(Math.round(p.x), 0, srcW - 1)
      const sy = clamp(Math.round(p.y), 0, srcH - 1)
      const si = (sy * srcW + sx) * 4
      const di = (y * outWidth + x) * 4
      dst[di] = srcData[si]
      dst[di + 1] = srcData[si + 1]
      dst[di + 2] = srcData[si + 2]
      dst[di + 3] = 255
    }
  }
  octx.putImageData(outImg, 0, 0)
  return outCanvas.toDataURL('image/jpeg', 0.72)
}

/** 将识别到的答题卡拉平并导出为紧凑 JPEG 缩略图 DataURL，用于人工复核对照 */
export function warpCardToCanvas(
  source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement,
  H: number[],
  specOrNumQ: number | CardSpec,
  outWidth = 420,
): string {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height
  if (!srcW || !srcH) return ''

  const srcCanvas = document.createElement('canvas')
  srcCanvas.width = srcW
  srcCanvas.height = srcH
  const sctx = srcCanvas.getContext('2d')
  if (!sctx) return ''
  sctx.drawImage(source, 0, 0, srcW, srcH)
  const srcData = sctx.getImageData(0, 0, srcW, srcH).data
  return warpRgbaToDataUrl({ data: srcData, width: srcW, height: srcH }, H, specOrNumQ, outWidth)
}
