// 答题卡几何布局（单位：毫米）。生成答题卡与识别答题卡共用这一份定义。
// 坐标系：以左上定位块中心为原点，x 向右，y 向下；四个定位块中心分别位于
// (0,0) (FRAME_W,0) (FRAME_W,frameH) (0,frameH)。

export type QuestionType = 'choice' | 'judge' | 'match'

export const CHOICE_OPTIONS = ['A', 'B', 'C', 'D'] as const
export const JUDGE_OPTIONS = ['A', 'B'] as const
export const MATCH_OPTIONS = ['A', 'B', 'C', 'D', 'E'] as const
export const OPTIONS = CHOICE_OPTIONS

export const MAX_Q = 50
export const MAX_CHOICE = 50
export const MAX_JUDGE = 30
export const MAX_MATCH = 20

export const MARKER = 8 // 定位块边长
export const FRAME_W = 186
export const CARD_W = 210
export const MARGIN_X = 12 // 卡片左右边缘到定位块中心
export const MARGIN_Y = 10 // 卡片上下边缘到定位块中心
export const BUBBLE_W = 5
export const BUBBLE_H = 3.6
export const PITCH_X = 7.5
export const ROW_H = 6
export const BLOCK_ROW_H = 36
export const COL_W = 46.5
export const Q_Y0 = 50
export const BAR_X0 = 22
export const BAR_PITCH = 5
export const BAR_CELL = 4
export const BAR_CELLS = 17
export const BAR2_X0 = 17
export const BAR2_CELLS = 27
export const SEAT_X0 = 30
export const SEAT_TENS_Y = 28
export const SEAT_UNITS_Y = 35
export const SEAT_TENS_MAX = 6
export const HALF_A4 = 148.5

export interface Pt {
  x: number
  y: number
}

export interface CardSpec {
  choiceCount: number
  judgeCount: number
  matchCount: number
}

export interface SectionLayout {
  type: QuestionType
  label: string
  headerX: number
  headerY: number
  count: number
  startIndex: number
  dividerX?: number
  dividerBottomY?: number
}

export interface QuestionLayout {
  index: number // 全局 0-based 索引
  num: number // 全局题号 1..totalQ
  sectionNum: number // 本大题内题号 1..count
  type: QuestionType
  options: readonly string[]
  numX: number // 题号文字右对齐位置
  y: number
  bubbles: Pt[]
}

export interface Layout {
  numQ: number
  spec: CardSpec
  barVersion: 1 | 2
  sections: SectionLayout[]
  frameH: number
  cardH: number
  perPage: 1 | 2
  questions: QuestionLayout[]
  seatTens: Pt[]
  seatUnits: Pt[]
  bar: Pt[]
  bar2: Pt[]
}

export function normalizeSpec(input: number | CardSpec): CardSpec {
  if (typeof input === 'number') {
    const choiceCount = Math.max(1, Math.min(MAX_CHOICE, Math.round(input || 1)))
    return { choiceCount, judgeCount: 0, matchCount: 0 }
  }
  let choiceCount = Math.max(0, Math.min(MAX_CHOICE, Math.round(input.choiceCount || 0)))
  const judgeCount = Math.max(0, Math.min(MAX_JUDGE, Math.round(input.judgeCount || 0)))
  const matchCount = Math.max(0, Math.min(MAX_MATCH, Math.round(input.matchCount || 0)))
  if (choiceCount + judgeCount + matchCount === 0) {
    choiceCount = 1
  }
  return { choiceCount, judgeCount, matchCount }
}

export function getTotalQuestions(spec: CardSpec): number {
  return spec.choiceCount + spec.judgeCount + spec.matchCount
}

export function specEquals(a: CardSpec, b: CardSpec): boolean {
  return (
    a.choiceCount === b.choiceCount &&
    a.judgeCount === b.judgeCount &&
    a.matchCount === b.matchCount
  )
}

export function getOptionsForType(type: QuestionType): readonly string[] {
  if (type === 'judge') return JUDGE_OPTIONS
  if (type === 'match') return MATCH_OPTIONS
  return CHOICE_OPTIONS
}

/** 顶部 v1 编码条（仅纯选择题）：起始 1101 + 6 位题数 + 6 位反码 + 结束 1，共 17 格 */
export function encodeBar(numQ: number): number[] {
  const bits = [1, 1, 0, 1]
  const v: number[] = []
  for (let i = 5; i >= 0; i--) v.push((numQ >> i) & 1)
  bits.push(...v, ...v.map((b) => 1 - b), 1)
  return bits
}

export function decodeBarBits(bits: number[]): number | null {
  if (bits.length !== BAR_CELLS) return null
  if (bits[0] !== 1 || bits[1] !== 1 || bits[2] !== 0 || bits[3] !== 1 || bits[16] !== 1) return null
  let n = 0
  for (let i = 0; i < 6; i++) {
    if (bits[4 + i] + bits[10 + i] !== 1) return null
    n = n * 2 + bits[4 + i]
  }
  if (n < 1 || n > MAX_Q) return null
  return n
}

function toBits(val: number, len: number): number[] {
  const out: number[] = []
  for (let i = len - 1; i >= 0; i--) out.push((val >> i) & 1)
  return out
}

function fromBits(bits: number[], start: number, len: number): number {
  let n = 0
  for (let i = 0; i < len; i++) n = n * 2 + bits[start + i]
  return n
}

function crc5(payload: number[]): number {
  let reg = 0
  for (const b of payload) {
    const top = (reg >> 4) & 1
    reg = ((reg << 1) | (b & 1)) & 0x1f
    if (top) reg ^= 0x05
  }
  for (let i = 0; i < 5; i++) {
    const top = (reg >> 4) & 1
    reg = (reg << 1) & 0x1f
    if (top) reg ^= 0x05
  }
  return reg
}

/** 顶部 v2 编码条（含判断/连线混合卡）：1011(4b) + choice(6b) + judge(5b) + match(5b) + crc5(5b) + 01(2b) = 27 格 */
export function encodeBarV2(spec: CardSpec): number[] {
  const s = normalizeSpec(spec)
  const payload = [
    ...toBits(s.choiceCount, 6),
    ...toBits(s.judgeCount, 5),
    ...toBits(s.matchCount, 5),
  ]
  const c = crc5(payload)
  return [1, 0, 1, 1, ...payload, ...toBits(c, 5), 0, 1]
}

export function decodeBarV2Bits(bits: number[]): CardSpec | null {
  if (bits.length !== BAR2_CELLS) return null
  if (
    bits[0] !== 1 ||
    bits[1] !== 0 ||
    bits[2] !== 1 ||
    bits[3] !== 1 ||
    bits[25] !== 0 ||
    bits[26] !== 1
  ) {
    return null
  }
  const payload = bits.slice(4, 20)
  const expectedCrc = crc5(payload)
  const gotCrc = fromBits(bits, 20, 5)
  if (expectedCrc !== gotCrc) return null
  const choiceCount = fromBits(bits, 4, 6)
  const judgeCount = fromBits(bits, 10, 5)
  const matchCount = fromBits(bits, 15, 5)
  if (choiceCount > MAX_CHOICE || judgeCount > MAX_JUDGE || matchCount > MAX_MATCH) return null
  if (choiceCount + judgeCount + matchCount < 1) return null
  return { choiceCount, judgeCount, matchCount }
}

const cache = new Map<string, Layout>()

export function getLayout(input: number | CardSpec): Layout {
  const spec = normalizeSpec(input)
  const key = `${spec.choiceCount}-${spec.judgeCount}-${spec.matchCount}`
  const hit = cache.get(key)
  if (hit) return hit

  const seatTens = Array.from({ length: SEAT_TENS_MAX + 1 }, (_, i) => ({
    x: SEAT_X0 + i * PITCH_X,
    y: SEAT_TENS_Y,
  }))
  const seatUnits = Array.from({ length: 10 }, (_, i) => ({
    x: SEAT_X0 + i * PITCH_X,
    y: SEAT_UNITS_Y,
  }))
  const bar = Array.from({ length: BAR_CELLS }, (_, i) => ({
    x: BAR_X0 + i * BAR_PITCH,
    y: 0,
  }))
  const bar2 = Array.from({ length: BAR2_CELLS }, (_, i) => ({
    x: BAR2_X0 + i * BAR_PITCH,
    y: 0,
  }))

  const isLegacyChoiceOnly = spec.judgeCount === 0 && spec.matchCount === 0
  const questions: QuestionLayout[] = []
  const sections: SectionLayout[] = []
  let maxY = Q_Y0

  if (isLegacyChoiceOnly) {
    for (let q = 1; q <= spec.choiceCount; q++) {
      const b = Math.floor((q - 1) / 5)
      const r = (q - 1) % 5
      const br = Math.floor(b / 4)
      const c = b % 4
      const colX = c * COL_W
      const y = Q_Y0 + br * BLOCK_ROW_H + r * ROW_H
      maxY = Math.max(maxY, y)
      questions.push({
        index: q - 1,
        num: q,
        sectionNum: q,
        type: 'choice',
        options: CHOICE_OPTIONS,
        numX: colX + 9,
        y,
        bubbles: CHOICE_OPTIONS.map((_, k) => ({ x: colX + 13 + k * PITCH_X, y })),
      })
    }
    const frameH = maxY + 10
    const cardH = frameH + 2 * MARGIN_Y
    const layout: Layout = {
      numQ: spec.choiceCount,
      spec,
      barVersion: 1,
      sections,
      frameH,
      cardH,
      perPage: cardH <= HALF_A4 ? 2 : 1,
      questions,
      seatTens,
      seatUnits,
      bar,
      bar2,
    }
    cache.set(key, layout)
    return layout
  }

  // 混合题型布局（选择 / 判断 / 连线；判断与连线空间允许时自动左右并排，更紧凑省纸）
  let cursorY = 46.5
  let globalIdx = 0

  const placeBlock = (
    type: QuestionType,
    count: number,
    baseTitle: string,
    cols: number,
    colW: number,
    numOff: number,
    bubbleOff: number,
    startX: number,
    headerX: number,
    headerY: number,
    dividerX?: number,
  ): number => {
    const opts = getOptionsForType(type)
    const sectionIdx = sections.length
    const prefix = ['一', '二', '三'][sectionIdx] || ''
    const sec: SectionLayout = {
      type,
      label: `${prefix}、${baseTitle}`,
      headerX,
      headerY,
      count,
      startIndex: globalIdx,
      dividerX,
    }
    sections.push(sec)

    const firstRowY = headerY + 5.0
    let secMaxY = firstRowY
    for (let q = 1; q <= count; q++) {
      const b = Math.floor((q - 1) / 5)
      const r = (q - 1) % 5
      const br = Math.floor(b / cols)
      const c = b % cols
      const colX = startX + c * colW
      const y = firstRowY + br * 34 + r * ROW_H
      secMaxY = Math.max(secMaxY, y)
      const globalNum = globalIdx + 1
      questions.push({
        index: globalIdx,
        num: globalNum,
        sectionNum: q,
        type,
        options: opts,
        numX: colX + numOff,
        y,
        bubbles: opts.map((_, k) => ({ x: colX + bubbleOff + k * PITCH_X, y })),
      })
      globalIdx++
    }
    if (dividerX != null) {
      sec.dividerBottomY = secMaxY + 2
    }
    return secMaxY
  }

  if (spec.choiceCount > 0) {
    maxY = placeBlock('choice', spec.choiceCount, '选择题（A–D）', 4, 46.5, 9, 13, 0, 4, cursorY)
    cursorY = maxY + 7.5
  }

  if (spec.judgeCount > 0 && spec.matchCount > 0) {
    const judgeCols = Math.ceil(spec.judgeCount / 5)
    const matchCols = Math.ceil(spec.matchCount / 5)
    const gap = judgeCols >= 4 ? 4 : 6
    const matchStartX = judgeCols * 31 + gap
    const canSideBySide = matchStartX + (matchCols - 1) * 58 + 46.5 <= 178

    if (canSideBySide) {
      const rowHeaderY = cursorY
      const judgeMaxY = placeBlock(
        'judge',
        spec.judgeCount,
        '判断(A/B)',
        judgeCols,
        31,
        8.5,
        12.5,
        0,
        4,
        rowHeaderY,
      )
      const matchMaxY = placeBlock(
        'match',
        spec.matchCount,
        '连线(A–E)',
        matchCols,
        58,
        9.5,
        14,
        matchStartX,
        matchStartX + 3,
        rowHeaderY,
        matchStartX - gap / 2,
      )
      const dividerBottom = Math.max(judgeMaxY, matchMaxY) + 2
      const lastSec = sections[sections.length - 1]
      if (lastSec) lastSec.dividerBottomY = dividerBottom
      maxY = Math.max(judgeMaxY, matchMaxY)
      cursorY = maxY + 7.5
    } else {
      const judgeMaxY = placeBlock(
        'judge',
        spec.judgeCount,
        '判断题（A=对/是，B=错/否）',
        6,
        31,
        8.5,
        12.5,
        0,
        4,
        cursorY,
      )
      cursorY = judgeMaxY + 7.5
      maxY = placeBlock(
        'match',
        spec.matchCount,
        '连线题（A–E）',
        3,
        58,
        9.5,
        14,
        0,
        4,
        cursorY,
      )
      cursorY = maxY + 7.5
    }
  } else {
    if (spec.judgeCount > 0) {
      maxY = placeBlock(
        'judge',
        spec.judgeCount,
        '判断题（A=对/是，B=错/否）',
        6,
        31,
        8.5,
        12.5,
        0,
        4,
        cursorY,
      )
      cursorY = maxY + 7.5
    }
    if (spec.matchCount > 0) {
      maxY = placeBlock(
        'match',
        spec.matchCount,
        '连线题（A–E）',
        3,
        58,
        9.5,
        14,
        0,
        4,
        cursorY,
      )
      cursorY = maxY + 7.5
    }
  }

  const frameH = maxY + 8
  const cardH = frameH + 2 * MARGIN_Y
  const layout: Layout = {
    numQ: globalIdx,
    spec,
    barVersion: 2,
    sections,
    frameH,
    cardH,
    perPage: cardH <= HALF_A4 ? 2 : 1,
    questions,
    seatTens,
    seatUnits,
    bar,
    bar2,
  }
  cache.set(key, layout)
  return layout
}
