import React, { useEffect, useMemo, useRef, useState } from 'react'
import { NumInput } from '../components/NumInput'
import { sheetA4Svg } from '../lib/cardSvg'
import {
  MAX_CHOICE,
  MAX_JUDGE,
  MAX_MATCH,
  getLayout,
  getTotalQuestions,
  normalizeSpec,
  type CardSpec,
} from '../lib/layout'
import { renderA4SvgToPdfBlob, shareOrDownloadPdf } from '../lib/pdfExport'

interface CardPageProps {
  defaultTitle?: string
  defaultSpec?: CardSpec
}

export const CardPage: React.FC<CardPageProps> = ({
  defaultTitle = '标准化答题卡',
  defaultSpec,
}) => {
  const initSpec = normalizeSpec(defaultSpec ?? 20)
  const [title, setTitle] = useState(defaultTitle)
  const [choiceEnabled, setChoiceEnabled] = useState(initSpec.choiceCount > 0)
  const [choiceCount, setChoiceCount] = useState(initSpec.choiceCount > 0 ? initSpec.choiceCount : 10)
  const [judgeEnabled, setJudgeEnabled] = useState(initSpec.judgeCount > 0)
  const [judgeCount, setJudgeCount] = useState(initSpec.judgeCount > 0 ? initSpec.judgeCount : 5)
  const [matchEnabled, setMatchEnabled] = useState(initSpec.matchCount > 0)
  const [matchCount, setMatchCount] = useState(initSpec.matchCount > 0 ? initSpec.matchCount : 5)
  const [twoUp, setTwoUp] = useState(true)
  const [pdfGenerating, setPdfGenerating] = useState(false)
  const [pdfNotice, setPdfNotice] = useState<string | null>(null)
  const [lastPdf, setLastPdf] = useState<{ url: string; name: string } | null>(null)
  const lastUrlRef = useRef<string | null>(null)

  useEffect(() => {
    return () => {
      if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current)
    }
  }, [])

  const spec = useMemo<CardSpec>(
    () =>
      normalizeSpec({
        choiceCount: choiceEnabled ? choiceCount : 0,
        judgeCount: judgeEnabled ? judgeCount : 0,
        matchCount: matchEnabled ? matchCount : 0,
      }),
    [choiceEnabled, choiceCount, judgeEnabled, judgeCount, matchEnabled, matchCount],
  )

  const totalQ = getTotalQuestions(spec)
  const layout = useMemo(() => getLayout(spec), [spec])
  const canTwoUp = layout.perPage === 2

  const previewSvg = useMemo(
    () => sheetA4Svg(spec, { title, twoUp: canTwoUp && twoUp, widthAttr: '100%' }),
    [spec, title, canTwoUp, twoUp],
  )

  const printSvg = useMemo(
    () => sheetA4Svg(spec, { title, twoUp: canTwoUp && twoUp, widthAttr: '210mm' }),
    [spec, title, canTwoUp, twoUp],
  )

  function toggleType(kind: 'choice' | 'judge' | 'match', checked: boolean) {
    const nextC = kind === 'choice' ? checked : choiceEnabled
    const nextJ = kind === 'judge' ? checked : judgeEnabled
    const nextM = kind === 'match' ? checked : matchEnabled
    if (!nextC && !nextJ && !nextM) return
    if (kind === 'choice') setChoiceEnabled(checked)
    if (kind === 'judge') setJudgeEnabled(checked)
    if (kind === 'match') setMatchEnabled(checked)
  }

  async function handleExportPdf() {
    if (pdfGenerating) return
    setPdfGenerating(true)
    setPdfNotice('正在生成高清 A4 PDF…')
    try {
      const rasterSvg = sheetA4Svg(spec, {
        title,
        twoUp: canTwoUp && twoUp,
        widthAttr: '1654',
      })
      const blob = await renderA4SvgToPdfBlob(rasterSvg, 1654, 2339)
      const safeTitle = (title.trim() || '标准化答题卡').replace(/[\\/:*?"<>|]/g, '_')
      const filename = `${safeTitle}_${totalQ}题_A4.pdf`
      const res = await shareOrDownloadPdf(blob, filename)

      if (lastUrlRef.current) URL.revokeObjectURL(lastUrlRef.current)
      lastUrlRef.current = res.url
      setLastPdf({ url: res.url, name: filename })

      if (res.method === 'share') {
        setPdfNotice('已调起系统分享/打印面板，可直接“打印”或“存储到文件”。')
      } else if (res.method === 'cancelled') {
        setPdfNotice('已生成 PDF，可点击下方链接打开或下载。')
      } else {
        setPdfNotice('已生成并开始下载 PDF（若手机端未自动弹出，请点下方“打开 PDF”）。')
      }
    } catch (err) {
      setPdfNotice(err instanceof Error ? `生成 PDF 失败：${err.message}` : '生成 PDF 失败')
    } finally {
      setPdfGenerating(false)
    }
  }

  function handlePrintClick() {
    const nav = navigator as Navigator & { standalone?: boolean }
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent)
    const isStandalone =
      nav.standalone === true ||
      Boolean(window.matchMedia?.('(display-mode: standalone)').matches)
    if (isIos && isStandalone) {
      void handleExportPdf()
      return
    }
    window.print()
  }

  function handleDownloadSvg() {
    const blob = new Blob([printSvg], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `答题卡_${totalQ}题_A4.svg`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  return (
    <>
      <div className="page-content no-print">
        <div className="card">
          <div className="card-title">
            <span>答题卡生成器（共 {totalQ} 题）</span>
            <span className="badge badge-info">
              {canTwoUp && twoUp ? 'A4 一页 2 张' : 'A4 单张'}
            </span>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="field">
              <span className="field-label">卡片标题</span>
              <input
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="例如：八上生物随堂小测"
              />
            </div>

            {/* 选择题 */}
            <div className="card" style={{ padding: '10px 12px', background: 'var(--surface-alt)' }}>
              <div className="row-between">
                <label className="row" style={{ fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={choiceEnabled}
                    onChange={(e) => toggleType('choice', e.target.checked)}
                  />
                  <span>选择题（A–D）</span>
                </label>
                {choiceEnabled && (
                  <div className="row" style={{ gap: 6 }}>
                    <NumInput
                      value={choiceCount}
                      min={1}
                      max={MAX_CHOICE}
                      fallback={10}
                      ariaLabel="选择题题量"
                      className="input"
                      onChange={setChoiceCount}
                    />
                  </div>
                )}
              </div>
              {choiceEnabled && (
                <div className="row" style={{ gap: 6, marginTop: 8 }}>
                  <span className="muted" style={{ fontSize: 12 }}>快速预设:</span>
                  {[10, 20, 30, 40, 50].map((n) => (
                    <button
                      key={n}
                      type="button"
                      className={`btn btn-sm ${choiceCount === n ? 'btn-primary' : ''}`}
                      onClick={() => setChoiceCount(n)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 判断题 + 连线题 */}
            <div className="row">
              <div
                className="card"
                style={{ flex: 1, padding: '10px 12px', background: 'var(--surface-alt)' }}
              >
                <label className="row" style={{ fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={judgeEnabled}
                    onChange={(e) => toggleType('judge', e.target.checked)}
                  />
                  <span>判断题 (A/B)</span>
                </label>
                {judgeEnabled && (
                  <div style={{ marginTop: 8 }}>
                    <NumInput
                      value={judgeCount}
                      min={1}
                      max={MAX_JUDGE}
                      fallback={5}
                      ariaLabel="判断题题量"
                      onChange={setJudgeCount}
                    />
                  </div>
                )}
              </div>

              <div
                className="card"
                style={{ flex: 1, padding: '10px 12px', background: 'var(--surface-alt)' }}
              >
                <label className="row" style={{ fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={matchEnabled}
                    onChange={(e) => toggleType('match', e.target.checked)}
                  />
                  <span>连线题 (A–E)</span>
                </label>
                {matchEnabled && (
                  <div style={{ marginTop: 8 }}>
                    <NumInput
                      value={matchCount}
                      min={1}
                      max={MAX_MATCH}
                      fallback={5}
                      ariaLabel="连线题题量"
                      onChange={setMatchCount}
                    />
                  </div>
                )}
              </div>
            </div>

            <label
              className="row"
              style={{
                fontSize: 13,
                cursor: canTwoUp ? 'pointer' : 'not-allowed',
                opacity: canTwoUp ? 1 : 0.55,
              }}
            >
              <input
                type="checkbox"
                checked={canTwoUp && twoUp}
                disabled={!canTwoUp}
                onChange={(e) => setTwoUp(e.target.checked)}
              />
              <span>
                A4 一页印 2 张省纸模式（卡片高度 ≤ 半张 A4 时自动支持，中间带裁剪虚线）
              </span>
            </label>

            <div className="row" style={{ marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 2 }}
                disabled={pdfGenerating}
                onClick={() => void handleExportPdf()}
              >
                {pdfGenerating ? '⏳ 正在生成 PDF…' : '📄 保存 / 分享 PDF'}
              </button>
              <button
                type="button"
                className="btn"
                style={{ flex: 1 }}
                onClick={handlePrintClick}
              >
                🖨 打印
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleDownloadSvg}
                title="下载矢量 SVG"
              >
                ⬇ SVG
              </button>
            </div>

            {(pdfNotice || lastPdf) && (
              <div
                style={{
                  padding: '9px 11px',
                  borderRadius: 10,
                  background: 'var(--primary-soft)',
                  fontSize: 13,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {pdfNotice && <div style={{ color: 'var(--primary-dark)' }}>{pdfNotice}</div>}
                {lastPdf && (
                  <div className="row" style={{ gap: 8 }}>
                    <a
                      href={lastPdf.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm btn-primary"
                      style={{ textDecoration: 'none' }}
                    >
                      打开 PDF
                    </a>
                    <a
                      href={lastPdf.url}
                      download={lastPdf.name}
                      className="btn btn-sm"
                      style={{ textDecoration: 'none' }}
                    >
                      下载 PDF 文件
                    </a>
                  </div>
                )}
              </div>
            )}

            <div className="muted" style={{ fontSize: 12, lineHeight: 1.5 }}>
              手机端推荐点「保存 / 分享 PDF」，可直接用系统分享菜单发送到微信、存到「文件」或直接无线打印；电脑端也可点「打印」选择「A4 纵向」「实际大小（100% 缩放）」。
            </div>
          </div>
        </div>

        <div className="card">
          <div className="card-title">
            <span>A4 排版预览</span>
            <span className="muted">含四角定位块 + 顶部编码条 + 01–60 座号区</span>
          </div>
          <div
            className="svg-preview"
            dangerouslySetInnerHTML={{ __html: previewSvg }}
          />
        </div>
      </div>

      {/* 仅供 @media print 使用的精确 210mm x 297mm 输出层 */}
      <div
        className="print-only"
        dangerouslySetInnerHTML={{ __html: printSvg }}
      />
    </>
  )
}
