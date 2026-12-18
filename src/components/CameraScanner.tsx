import React, { useEffect, useRef, useState } from 'react'
import {
  getTotalQuestions,
  normalizeSpec,
  specEquals,
  type CardSpec,
} from '../lib/layout'
import { recognizeCard, warpRgbaToDataUrl, type OmrResult } from '../lib/omr'

export interface ScannerCapturePayload {
  result: OmrResult
  thumbnail: string
}

interface CameraScannerProps {
  mode: 'grade' | 'key'
  expectedSpec: number | CardSpec
  answerKey?: string[]
  bannerText?: string
  lastToast?: string | null
  paused?: boolean
  voiceEnabled?: boolean
  onToggleVoice?: () => void
  resetLockTrigger?: number
  onCapture: (payload: ScannerCapturePayload) => void
  onFallbackUpload?: () => void
  onClose: () => void
}

export const CameraScanner: React.FC<CameraScannerProps> = ({
  mode,
  expectedSpec,
  answerKey = [],
  bannerText,
  lastToast,
  paused = false,
  voiceEnabled = true,
  onToggleVoice,
  resetLockTrigger = 0,
  onCapture,
  onFallbackUpload,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const overlayRef = useRef<HTMLCanvasElement | null>(null)
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)

  const [error, setError] = useState<string | null>(null)
  const [torchSupported, setTorchSupported] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const [manualPause, setManualPause] = useState(false)
  const [hint, setHint] = useState('请将答题卡四角黑块完整放入画面中')

  const pausedRef = useRef(paused || manualPause)
  pausedRef.current = paused || manualPause

  const onCaptureRef = useRef(onCapture)
  onCaptureRef.current = onCapture

  const answerKeyRef = useRef(answerKey)
  answerKeyRef.current = answerKey

  const expectedSpecRef = useRef<CardSpec>(normalizeSpec(expectedSpec))
  expectedSpecRef.current = normalizeSpec(expectedSpec)

  const resetLockTriggerRef = useRef(resetLockTrigger)
  resetLockTriggerRef.current = resetLockTrigger

  useEffect(() => {
    let active = true
    let rafId = 0
    let timerId = 0

    let recentSigs: { sig: string; ts: number }[] = []
    let lockedSig = ''
    let missCount = 0
    let seenResetTrigger = resetLockTriggerRef.current

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('当前浏览器不支持摄像头访问（请确保通过 HTTPS 打开页面）')
        return
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 960 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        })
        if (!active) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        const track = stream.getVideoTracks()[0]
        const caps = track?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean } | undefined
        if (caps?.torch) {
          setTorchSupported(true)
        }
        const video = videoRef.current
        if (video) {
          video.srcObject = stream
          await video.play().catch(() => {})
        }
        scheduleLoop()
      } catch (e) {
        const msg = e instanceof Error ? e.message : '无法打开摄像头'
        setError(`摄像头启动失败：${msg}。请检查相机权限，或使用“拍照/选图”功能。`)
      }
    }

    function drawOverlay(res: OmrResult | null, procW: number, procH: number) {
      const canvas = overlayRef.current
      if (!canvas) return
      const rect = canvas.getBoundingClientRect()
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const cw = Math.max(1, Math.round(rect.width * dpr))
      const ch = Math.max(1, Math.round(rect.height * dpr))
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw
        canvas.height = ch
      }
      const ctx = canvas.getContext('2d')!
      ctx.clearRect(0, 0, cw, ch)

      if (!res?.ok || !res.corners || procW === 0 || procH === 0) {
        // 中央引导框
        const boxW = cw * 0.82
        const boxH = ch * 0.52
        const bx = (cw - boxW) / 2
        const by = (ch - boxH) / 2
        ctx.strokeStyle = 'rgba(255,255,255,0.45)'
        ctx.lineWidth = 2 * dpr
        ctx.setLineDash([8 * dpr, 6 * dpr])
        ctx.strokeRect(bx, by, boxW, boxH)
        ctx.setLineDash([])
        return
      }

      // object-fit: cover 坐标映射
      const scale = Math.max(cw / procW, ch / procH)
      const offX = (cw - procW * scale) / 2
      const offY = (ch - procH * scale) / 2
      const mapPt = (p: { x: number; y: number }) => ({
        x: p.x * scale + offX,
        y: p.y * scale + offY,
      })

      const pts = res.corners.map(mapPt)
      ctx.strokeStyle = res.needsReview ? '#f59e0b' : '#10b981'
      ctx.lineWidth = 3 * dpr
      ctx.beginPath()
      ctx.moveTo(pts[0].x, pts[0].y)
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y)
      ctx.closePath()
      ctx.stroke()

      // 绘制 AR 气泡反馈（支持 2/4/5 选项）
      const key = answerKeyRef.current
      if (res.questions) {
        for (const q of res.questions) {
          const correctOpt = key[q.num - 1]
          const chosenIdx = q.answer ? q.options.indexOf(q.answer) : -1
          const correctIdx = correctOpt ? q.options.indexOf(correctOpt) : -1

          if (mode === 'key') {
            if (chosenIdx >= 0 && q.centerPx[chosenIdx]) {
              const p = mapPt(q.centerPx[chosenIdx])
              ctx.strokeStyle = '#3b82f6'
              ctx.lineWidth = 2.5 * dpr
              ctx.beginPath()
              ctx.arc(p.x, p.y, 7 * dpr, 0, Math.PI * 2)
              ctx.stroke()
            }
            continue
          }

          if (q.status !== 'ok') {
            const anchor = q.centerPx[0] ? mapPt(q.centerPx[0]) : null
            if (anchor) {
              ctx.strokeStyle = '#f59e0b'
              ctx.lineWidth = 2 * dpr
              ctx.beginPath()
              ctx.arc(anchor.x, anchor.y, 7 * dpr, 0, Math.PI * 2)
              ctx.stroke()
            }
          } else if (chosenIdx >= 0 && q.centerPx[chosenIdx]) {
            const isRight = !correctOpt || q.answer === correctOpt
            const p = mapPt(q.centerPx[chosenIdx])
            ctx.strokeStyle = isRight ? '#10b981' : '#ef4444'
            ctx.lineWidth = 2.5 * dpr
            ctx.beginPath()
            ctx.arc(p.x, p.y, 6.5 * dpr, 0, Math.PI * 2)
            ctx.stroke()

            if (!isRight && correctIdx >= 0 && q.centerPx[correctIdx]) {
              const cp = mapPt(q.centerPx[correctIdx])
              ctx.fillStyle = 'rgba(16, 185, 129, 0.85)'
              ctx.beginPath()
              ctx.arc(cp.x, cp.y, 4.5 * dpr, 0, Math.PI * 2)
              ctx.fill()
            }
          }
        }
      }
    }

    function tick() {
      if (!active) return
      if (resetLockTriggerRef.current !== seenResetTrigger) {
        seenResetTrigger = resetLockTriggerRef.current
        lockedSig = ''
        recentSigs = []
        missCount = 0
      }

      const video = videoRef.current
      if (!video || video.readyState < 2 || pausedRef.current) {
        if (pausedRef.current) drawOverlay(null, 0, 0)
        scheduleLoop()
        return
      }

      const vw = video.videoWidth
      const vh = video.videoHeight
      if (!vw || !vh) {
        scheduleLoop()
        return
      }

      const scale = Math.min(1, 900 / Math.max(vw, vh))
      const pw = Math.round(vw * scale)
      const ph = Math.round(vh * scale)

      let wc = workCanvasRef.current
      if (!wc) {
        wc = document.createElement('canvas')
        workCanvasRef.current = wc
      }
      if (wc.width !== pw || wc.height !== ph) {
        wc.width = pw
        wc.height = ph
      }
      const wctx = wc.getContext('2d', { willReadFrequently: true })!
      wctx.drawImage(video, 0, 0, pw, ph)
      const imgData = wctx.getImageData(0, 0, pw, ph)
      const rgba = { data: imgData.data, width: pw, height: ph }

      const res = recognizeCard(rgba, expectedSpecRef.current)
      drawOverlay(res, pw, ph)

      const now = Date.now()
      recentSigs = recentSigs.filter((e) => now - e.ts <= 600)

      if (!res.ok) {
        missCount++
        if (missCount >= 3) {
          lockedSig = ''
        }
        setHint(res.reason || '请将答题卡四角黑块完整放入画面中')
      } else {
        missCount = 0
        const answersStr = (res.questions ?? []).map((q) => q.answer || '_').join('')
        const specSig = res.spec
          ? `${res.spec.choiceCount}-${res.spec.judgeCount}-${res.spec.matchCount}`
          : String(res.numQ)
        const sig = `${specSig}|${res.seat?.seat ?? 'x'}|${answersStr}`
        recentSigs.push({ sig, ts: now })

        const expSpec = expectedSpecRef.current
        const expTotal = getTotalQuestions(expSpec)
        const specMatches = res.spec ? specEquals(res.spec, expSpec) : res.numQ === expTotal
        const isCleanHit = !res.needsReview && specMatches
        const matchCount = recentSigs.filter((e) => e.sig === sig).length

        setHint(
          !specMatches
            ? `检测到 ${res.numQ} 题卡（当前考试为 ${expTotal} 题）`
            : '已对准，极速识别中…',
        )

        if (sig !== lockedSig && (isCleanHit || matchCount >= 2)) {
          lockedSig = sig
          recentSigs = []
          const thumbnail = res.homography
            ? warpRgbaToDataUrl(rgba, res.homography, res.spec ?? res.numQ, 300)
            : ''
          onCaptureRef.current({ result: res, thumbnail })
        }
      }

      scheduleLoop()
    }

    function scheduleLoop() {
      if (!active) return
      timerId = window.setTimeout(() => {
        rafId = requestAnimationFrame(tick)
      }, 25)
    }

    startCamera()

    return () => {
      active = false
      clearTimeout(timerId)
      cancelAnimationFrame(rafId)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
  }, [mode])

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks()[0]
    if (!track) return
    const next = !torchOn
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      })
      setTorchOn(next)
    } catch {
      // ignore unsupported torch errors
    }
  }

  return (
    <div className="scanner-overlay no-print">
      <div className="scanner-stage">
        <video ref={videoRef} className="scanner-video" playsInline muted autoPlay />
        <canvas ref={overlayRef} className="scanner-canvas" />

        <div className="scanner-topbar">
          <button className="btn btn-sm" onClick={onClose}>
            ✕ 退出
          </button>
          <div style={{ fontSize: 13, fontWeight: 700, textAlign: 'center' }}>
            {bannerText || (mode === 'key' ? '扫描标准答案卡' : '连扫阅卷中')}
          </div>
          <div className="row" style={{ gap: 6 }}>
            {mode === 'grade' && onToggleVoice && (
              <button className="btn btn-sm" onClick={onToggleVoice}>
                {voiceEnabled ? '🔊 语音' : '🔇 静音'}
              </button>
            )}
            {torchSupported && (
              <button className="btn btn-sm" onClick={toggleTorch}>
                {torchOn ? '🔦 关灯' : '🔦 补光'}
              </button>
            )}
            <button className="btn btn-sm" onClick={() => setManualPause((p) => !p)}>
              {manualPause ? '▶ 继续' : '⏸ 暂停'}
            </button>
          </div>
        </div>

        <div className="scanner-bottombar">
          {lastToast && <div className="scanner-toast">{lastToast}</div>}
          {error ? (
            <div className="card" style={{ color: '#0f172a' }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>无法启动相机</div>
              <div className="muted" style={{ marginBottom: 10 }}>
                {error}
              </div>
              <div className="row">
                {onFallbackUpload && (
                  <button
                    className="btn btn-primary"
                    onClick={() => {
                      onClose()
                      onFallbackUpload()
                    }}
                  >
                    拍照 / 从相册选图
                  </button>
                )}
                <button className="btn" onClick={onClose}>
                  返回
                </button>
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', fontSize: 13, color: 'rgba(255,255,255,0.92)' }}>
              {paused || manualPause ? '已暂停识别' : hint}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
