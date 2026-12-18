import {
  BAR_CELL,
  BUBBLE_H,
  BUBBLE_W,
  CARD_W,
  FRAME_W,
  HALF_A4,
  MARGIN_X,
  MARGIN_Y,
  MARKER,
  encodeBar,
  encodeBarV2,
  getLayout,
  type CardSpec,
  type Pt,
} from './layout'

export interface CardOptions {
  title?: string
  /** 测试用：预先涂好的答案（每题对应选项字母或 ''），以及座号 */
  filled?: { answers?: string[]; seat?: number }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

const FONT = `font-family="'PingFang SC','Microsoft YaHei','Heiti SC',sans-serif"`

function bubble(p: Pt, label: string, filled: boolean): string {
  const x = p.x - BUBBLE_W / 2
  const y = p.y - BUBBLE_H / 2
  if (filled) {
    return `<rect x="${x}" y="${y}" width="${BUBBLE_W}" height="${BUBBLE_H}" rx="0.8" fill="#222"/>`
  }
  return (
    `<rect x="${x}" y="${y}" width="${BUBBLE_W}" height="${BUBBLE_H}" rx="0.8" fill="none" stroke="#777" stroke-width="0.25"/>` +
    `<text x="${p.x}" y="${p.y + 0.95}" font-size="2.6" text-anchor="middle" fill="#888" font-family="Arial,sans-serif">${label}</text>`
  )
}

/** 生成一张答题卡的 SVG 内容（不含外层 <svg>），坐标单位毫米，原点为左上定位块中心 */
export function cardInner(specOrNumQ: number | CardSpec, opts: CardOptions = {}): string {
  const L = getLayout(specOrNumQ)
  const H = L.frameH
  const out: string[] = []
  // 白底
  out.push(`<rect x="${-MARGIN_X}" y="${-MARGIN_Y}" width="${CARD_W}" height="${L.cardH}" fill="#fff"/>`)
  // 定位块
  for (const [x, y] of [
    [0, 0],
    [FRAME_W, 0],
    [FRAME_W, H],
    [0, H],
  ]) {
    out.push(`<rect x="${x - MARKER / 2}" y="${y - MARKER / 2}" width="${MARKER}" height="${MARKER}" fill="#000"/>`)
  }
  // 编码条（v1 纯选择题 / v2 混合题型）
  const barBits = L.barVersion === 1 ? encodeBar(L.numQ) : encodeBarV2(L.spec)
  const barPts = L.barVersion === 1 ? L.bar : L.bar2
  barBits.forEach((b, i) => {
    if (b) {
      const p = barPts[i]
      out.push(`<rect x="${p.x - BAR_CELL / 2}" y="${p.y - BAR_CELL / 2}" width="${BAR_CELL}" height="${BAR_CELL}" fill="#000"/>`)
    }
  })
  out.push(`<text x="${FRAME_W - 8}" y="1.2" font-size="3" text-anchor="end" fill="#666" ${FONT}>共${L.numQ}题</text>`)
  // 标题
  const title = (opts.title || '').trim() || '标准化答题卡'
  out.push(`<text x="${FRAME_W / 2}" y="12.5" font-size="5" font-weight="bold" text-anchor="middle" fill="#000" ${FONT}>${esc(title)}</text>`)
  // 姓名/班级
  out.push(`<text x="6" y="21" font-size="3.6" fill="#000" ${FONT}>姓名：</text>`)
  out.push(`<line x1="17" y1="21.6" x2="62" y2="21.6" stroke="#000" stroke-width="0.25"/>`)
  out.push(`<text x="68" y="21" font-size="3.6" fill="#000" ${FONT}>班级：</text>`)
  out.push(`<line x1="79" y1="21.6" x2="112" y2="21.6" stroke="#000" stroke-width="0.25"/>`)
  out.push(`<text x="118" y="21" font-size="3.6" fill="#000" ${FONT}>得分：</text>`)
  out.push(`<line x1="129" y1="21.6" x2="160" y2="21.6" stroke="#000" stroke-width="0.25"/>`)
  // 座号
  const seat = opts.filled?.seat
  const tens = seat != null ? Math.floor(seat / 10) : -1
  const units = seat != null ? seat % 10 : -1
  out.push(`<text x="6" y="${L.seatTens[0].y + 1.2}" font-size="3.2" fill="#000" ${FONT}>座号十位</text>`)
  out.push(`<text x="6" y="${L.seatUnits[0].y + 1.2}" font-size="3.2" fill="#000" ${FONT}>座号个位</text>`)
  L.seatTens.forEach((p, i) => out.push(bubble(p, String(i), i === tens)))
  L.seatUnits.forEach((p, i) => out.push(bubble(p, String(i), i === units)))
  // 说明
  const ix = 110
  out.push(`<text x="${ix}" y="28.6" font-size="2.8" fill="#333" ${FONT}>填涂说明：用 2B 铅笔把方框涂满涂黑。</text>`)
  out.push(`<text x="${ix}" y="33" font-size="2.8" fill="#333" ${FONT}>正确：</text>`)
  out.push(`<rect x="${ix + 9}" y="30.7" width="${BUBBLE_W}" height="${BUBBLE_H}" rx="0.8" fill="#222"/>`)
  out.push(`<text x="${ix + 18}" y="33" font-size="2.8" fill="#333" ${FONT}>错误：打勾、画圈、只涂一半</text>`)
  out.push(`<text x="${ix}" y="37.4" font-size="2.8" fill="#333" ${FONT}>改涂请擦干净；勿折叠，勿弄脏四角黑块。</text>`)
  out.push(`<line x1="-4" y1="42" x2="${FRAME_W + 4}" y2="42" stroke="#bbb" stroke-width="0.25" stroke-dasharray="1 1"/>`)

  // 混合题型分区标题与并排分隔线
  for (const sec of L.sections) {
    out.push(
      `<text x="${sec.headerX}" y="${sec.headerY}" font-size="3.0" font-weight="bold" fill="#1e293b" ${FONT}>${esc(sec.label)}</text>`,
    )
    if (sec.dividerX != null && sec.dividerBottomY != null) {
      out.push(
        `<line x1="${sec.dividerX}" y1="${sec.headerY - 2.5}" x2="${sec.dividerX}" y2="${sec.dividerBottomY}" stroke="#cbd5e1" stroke-width="0.25" stroke-dasharray="1 1"/>`,
      )
    }
  }

  // 题目
  const ans = opts.filled?.answers
  for (const q of L.questions) {
    out.push(`<text x="${q.numX}" y="${q.y + 1.1}" font-size="3.2" text-anchor="end" fill="#000" font-family="Arial,sans-serif">${q.num}</text>`)
    q.bubbles.forEach((p, k) => out.push(bubble(p, q.options[k], ans?.[q.index] === q.options[k])))
  }
  return out.join('')
}

function svgSizeAttrs(widthAttr: string, mmW: number, mmH: number): string {
  if (widthAttr.endsWith('mm')) {
    return `width="${widthAttr}" height="${mmH}mm"`
  }
  if (/^\d+(\.\d+)?$/.test(widthAttr)) {
    const pxH = Math.round((Number(widthAttr) * mmH) / mmW)
    return `width="${widthAttr}" height="${pxH}"`
  }
  return `width="${widthAttr}"`
}

/** 单张答题卡完整 SVG（宽 210mm） */
export function cardSvg(specOrNumQ: number | CardSpec, opts: CardOptions = {}, widthAttr = `${CARD_W}mm`): string {
  const L = getLayout(specOrNumQ)
  const sizeAttrs = svgSizeAttrs(widthAttr, CARD_W, L.cardH)
  return `<svg xmlns="http://www.w3.org/2000/svg" ${sizeAttrs} viewBox="${-MARGIN_X} ${-MARGIN_Y} ${CARD_W} ${L.cardH}">${cardInner(specOrNumQ, opts)}</svg>`
}

/** A4 排版打印 SVG（210mm × 297mm），支持一页两张并带裁剪虚线 */
export function sheetA4Svg(
  specOrNumQ: number | CardSpec,
  opts: CardOptions & { twoUp?: boolean; widthAttr?: string } = {},
): string {
  const L = getLayout(specOrNumQ)
  const useTwoUp = opts.twoUp !== false && L.perPage === 2
  const inner = cardInner(specOrNumQ, opts)
  const out: string[] = [`<rect x="0" y="0" width="210" height="297" fill="#fff"/>`]

  if (useTwoUp) {
    const topY = (HALF_A4 - L.cardH) / 2
    const botY = HALF_A4 + (HALF_A4 - L.cardH) / 2
    out.push(`<g transform="translate(${MARGIN_X}, ${topY + MARGIN_Y})">${inner}</g>`)
    out.push(`<line x1="6" y1="${HALF_A4}" x2="204" y2="${HALF_A4}" stroke="#94a3b8" stroke-width="0.35" stroke-dasharray="2.5 2"/>`)
    out.push(`<text x="10" y="${HALF_A4 - 1.2}" font-size="2.6" fill="#64748b" ${FONT}>✂ 沿虚线裁剪</text>`)
    out.push(`<g transform="translate(${MARGIN_X}, ${botY + MARGIN_Y})">${inner}</g>`)
  } else {
    const topY = 10
    out.push(`<g transform="translate(${MARGIN_X}, ${topY + MARGIN_Y})">${inner}</g>`)
  }

  const widthAttr = opts.widthAttr ?? '210mm'
  const sizeAttrs = svgSizeAttrs(widthAttr, 210, 297)
  return `<svg xmlns="http://www.w3.org/2000/svg" ${sizeAttrs} viewBox="0 0 210 297">${out.join('')}</svg>`
}

/** 生成模拟学生涂卡数据，供端到端自测或演示 */
export function generateMockFilledCard(
  specOrNumQ: number | CardSpec,
  answerKey: string[],
  seat: number,
  errorRate = 0.2,
): { answers: string[]; seat: number } {
  const L = getLayout(specOrNumQ)
  const answers: string[] = []
  for (const q of L.questions) {
    const opts = q.options
    const k = answerKey[q.index]
    const correct = opts.includes(k) ? k : opts[q.index % opts.length]
    if (Math.random() >= errorRate) {
      answers.push(correct)
    } else {
      const others = opts.filter((o) => o !== correct)
      answers.push(others[Math.floor(Math.random() * others.length)])
    }
  }
  return { answers, seat }
}
