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

const CAMERA_KEY = 'quick-omr-camera-id'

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
  const [lowLight, setLowLight] = useState(false)
  const [cameraDevices, setCameraDevices] = useState<{ deviceId: string; label: string }[]>([])
  const [selectedCameraId, setSelectedCameraId] = useState<string>(() => {
    try {
      return localStorage.getItem(CAMERA_KEY) || ''
    } catch {
      return ''
    }
  })
  const [activeCameraId, setActiveCameraId] = useState<string>('')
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

    let lockedSig = ''
    let missCount = 0
    let seenResetTrigger = resetLockTriggerRef.current
    let steadyState: {
      sig: string
      firstTs: number
      lastTs: number
      count: number
      lastCorners: [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }]
    } | null = null

    async function startCamera() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('当前浏览器不支持摄像头访问（请确保通过 HTTPS 打开页面）')
        return
      }
      setError(null)
      setTorchOn(false)
      setTorchSupported(false)
      try {
        const baseVideo: MediaTrackConstraints = {
          width: { ideal: 1600 },
          height: { ideal: 1200 },
        }
        let stream: MediaStream
        if (selectedCameraId) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              video: { ...baseVideo, deviceId: { exact: selectedCameraId } },
              audio: false,
            })
          } catch {
            stream = await navigator.mediaDevices.getUserMedia({
              video: { ...baseVideo, facingMode: { ideal: 'environment' } },
              audio: false,
            })
          }
        } else {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { ...baseVideo, facingMode: { ideal: 'environment' } },
            audio: false,
          })
        }
        if (!active) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        const track = stream.getVideoTracks()[0]
        const settings = track?.getSettings?.() as
          | (MediaTrackSettings & { deviceId?: string; zoom?: number })
          | undefined
        if (settings?.deviceId) {
          setActiveCameraId(settings.deviceId)
        }

        const caps = track?.getCapabilities?.() as
          | (MediaTrackCapabilities & {
              torch?: boolean
              focusMode?: string[]
              zoom?: { min: number; max: number }
            })
          | undefined
        if (caps?.torch) {
          setTorchSupported(true)
        }
        const adv: Record<string, unknown>[] = []
        if (caps?.focusMode?.includes('continuous')) {
          adv.push({ focusMode: 'continuous' })
        }
        if (caps?.zoom && settings?.zoom != null && settings.zoom > 1.05 && caps.zoom.min <= 1) {
          adv.push({ zoom: Math.max(caps.zoom.min, Math.min(1, caps.zoom.max)) })
        }
        if (adv.length > 0) {
          track
            .applyConstraints({
              advanced: adv as unknown as MediaTrackConstraintSet[],
            })
            .catch(() => {})
        }

        if (navigator.mediaDevices.enumerateDevices) {
          navigator.mediaDevices
            .enumerateDevices()
            .then((devs) => {
              if (!active) return
              const videos = devs.filter((d) => d.kind === 'videoinput')
              const rear = videos.filter((d) => !/front|user|selfie|前置/i.test(d.label))
              setCameraDevices((rear.length > 0 ? rear : videos).map((d) => ({ deviceId: d.deviceId, label: d.label })))
            })
            .catch(() => {})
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

    function drawOverlay(
      res: OmrResult | null,
      procW: number,
      procH: number,
      phase: 'searching' | 'aligning' | 'locked' = 'searching',
    ) {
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

      // 与 CSS object-fit: contain 完全一致的完整视野映射
      const hasFrame = procW > 0 && procH > 0
      const scale = hasFrame ? Math.min(cw / procW, ch / procH) : 1
      const offX = hasFrame ? (cw - procW * scale) / 2 : 0
      const offY = hasFrame ? (ch - procH * scale) / 2 : 0
      const viewW = hasFrame ? procW * scale : cw
      const viewH = hasFrame ? procH * scale : ch

      if (!res?.ok || !res.corners || !hasFrame) {
        // 中央引导框（完整落在视频画面内）
        const boxW = viewW * 0.86
        const boxH = viewH * 0.72
        const bx = offX + (viewW - boxW) / 2
        const by = offY + (viewH - boxH) / 2
        ctx.strokeStyle = 'rgba(255,255,255,0.5)'
        ctx.lineWidth = 2 * dpr
        ctx.setLineDash([8 * dpr, 6 * dpr])
        ctx.strokeRect(bx, by, boxW, boxH)
        ctx.setLineDash([])
        return
      }

      const mapPt = (p: { x: number; y: number }) => ({
        x: p.x * scale + offX,
        y: p.y * scale + offY,
      })

      const pts = res.corners.map(mapPt)
      ctx.strokeStyle =
        phase === 'aligning' ? '#38bdf8' : res.needsReview ? '#f59e0b' : '#10b981'
      ctx.lineWidth = (phase === 'aligning' ? 2.5 : 3) * dpr
      ctx.beginPath()
      ctx.moveTo(pts[0].x, pts[0].y)
      for (let i = 1; i < 4; i++) ctx.lineTo(pts[i].x, pts[i].y)
      ctx.closePath()
      ctx.stroke()

      if (phase === 'aligning') {
        return
      }

      // 绘制 AR 气泡反馈（支持 2/4/5 选项；浅涂已识别按正常对错标记）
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

          if (q.status === 'blank' || q.status === 'multi') {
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
        steadyState = null
        missCount = 0
      }

      const video = videoRef.current
      if (!video || video.readyState < 2 || pausedRef.current) {
        if (pausedRef.current) {
          steadyState = null
          drawOverlay(null, 0, 0, 'searching')
        }
        scheduleLoop()
        return
      }

      const vw = video.videoWidth
      const vh = video.videoHeight
      if (!vw || !vh) {
        scheduleLoop()
        return
      }

      const scale = Math.min(1, 1100 / Math.max(vw, vh))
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
      const now = Date.now()
      const isDim = (res.avgLuma ?? 255) < 88 || (res.contrast != null && res.contrast < 62)
      setLowLight(isDim)

      if (!res.ok || !res.corners) {
        missCount++
        steadyState = null
        if (missCount >= 3) {
          lockedSig = ''
        }
        drawOverlay(null, pw, ph, 'searching')
        setHint(
          (res.avgLuma ?? 255) < 75
            ? '环境光线偏暗，建议开启右上角补光灯并保持四角黑块入框'
            : res.reason || '请将答题卡四角黑块完整放入画面中',
        )
      } else {
        missCount = 0
        const corners = res.corners
        const quadArea =
          Math.abs(
            corners[0].x * corners[1].y -
              corners[1].x * corners[0].y +
              (corners[1].x * corners[2].y - corners[2].x * corners[1].y) +
              (corners[2].x * corners[3].y - corners[3].x * corners[2].y) +
              (corners[3].x * corners[0].y - corners[0].x * corners[3].y),
          ) * 0.5
        const areaOk = quadArea >= pw * ph * 0.14
        const marginOk = corners.every((c) => c.x >= 4 && c.x <= pw - 5 && c.y >= 4 && c.y <= ph - 5)
        const barGap = res.barGap ?? 0
        const contrast = res.contrast ?? 0
        const qualityOk = barGap >= 24 && contrast >= 38

        const answersStr = (res.questions ?? []).map((q) => q.answer || '_').join('')
        const specSig = res.spec
          ? `${res.spec.choiceCount}-${res.spec.judgeCount}-${res.spec.matchCount}`
          : String(res.numQ)
        const sig = `${specSig}|${res.seat?.seat ?? 'x'}|${answersStr}`

        const expSpec = expectedSpecRef.current
        const expTotal = getTotalQuestions(expSpec)
        const specMatches = res.spec ? specEquals(res.spec, expSpec) : res.numQ === expTotal

        if (sig === lockedSig) {
          drawOverlay(res, pw, ph, 'locked')
          setHint('当前卡已识别，请换下一张答题卡')
        } else if (!areaOk || !marginOk) {
          steadyState = null
          drawOverlay(res, pw, ph, 'aligning')
          setHint('请将答题卡放正并尽量占满引导框')
        } else if (!qualityOk) {
          steadyState = null
          drawOverlay(res, pw, ph, 'aligning')
          setHint(
            contrast < 48 || (res.avgLuma ?? 255) < 75
              ? '光线偏暗或反差过低，建议打开补光灯或移到亮处'
              : '画面尚未对清，请拿稳手机等待对焦…',
          )
        } else {
          const moveLimit = Math.max(12, Math.min(pw, ph) * 0.022)
          let maxMove = Infinity
          if (steadyState && now - steadyState.lastTs <= 380 && steadyState.sig === sig) {
            maxMove = Math.max(
              ...corners.map((c, i) =>
                Math.hypot(c.x - steadyState!.lastCorners[i].x, c.y - steadyState!.lastCorners[i].y),
              ),
            )
          }

          if (steadyState && maxMove <= moveLimit) {
            steadyState.count++
            steadyState.lastTs = now
            steadyState.lastCorners = corners
          } else {
            steadyState = {
              sig,
              firstTs: now,
              lastTs: now,
              count: 1,
              lastCorners: corners,
            }
          }

          const requiredFrames = 3
          const requiredMs = contrast < 78 || res.needsReview || !specMatches ? 300 : 200
          const isSteadyLocked =
            steadyState.count >= requiredFrames && now - steadyState.firstTs >= requiredMs

          if (!isSteadyLocked) {
            drawOverlay(res, pw, ph, 'aligning')
            if (!specMatches) {
              setHint(`检测到 ${res.numQ} 题卡（当前考试为 ${expTotal} 题）`)
            } else if (maxMove > moveLimit && maxMove !== Infinity) {
              setHint('画面仍在移动，请拿稳对准…')
            } else {
              setHint('已框住答题卡，正在稳定对焦…')
            }
          } else {
            lockedSig = sig
            steadyState = null
            drawOverlay(res, pw, ph, 'locked')
            setHint('识别完成！')
            const thumbnail = res.homography
              ? warpRgbaToDataUrl(rgba, res.homography, res.spec ?? res.numQ, 300)
              : ''
            onCaptureRef.current({ result: res, thumbnail })
          }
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
  }, [mode, selectedCameraId])

  function switchCameraLens() {
    if (cameraDevices.length <= 1) return
    const curId = selectedCameraId || activeCameraId
    const idx = cameraDevices.findIndex((d) => d.deviceId === curId)
    const next = cameraDevices[(idx + 1) % cameraDevices.length]
    if (!next) return
    setSelectedCameraId(next.deviceId)
    try {
      localStorage.setItem(CAMERA_KEY, next.deviceId)
    } catch {
      // ignore
    }
  }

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
            {cameraDevices.length > 1 && (
              <button className="btn btn-sm" onClick={switchCameraLens} title="切换后置镜头/广角">
                📷 镜头
              </button>
            )}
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
          {!error && lowLight && torchSupported && !torchOn && !paused && !manualPause && (
            <button
              type="button"
              className="btn btn-sm"
              style={{
                background: '#f59e0b',
                borderColor: '#f59e0b',
                color: '#0f172a',
                fontWeight: 700,
              }}
              onClick={toggleTorch}
            >
              💡 当前光线偏暗，点此开启补光灯
            </button>
          )}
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
