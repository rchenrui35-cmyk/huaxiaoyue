import { hasAndroidTts } from './androidBridge'

let audioCtx: AudioContext | null = null
let speechTimer = 0

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) return null
  if (!audioCtx) {
    audioCtx = new Ctx()
  }
  return audioCtx
}

/** 必须在用户点击按钮事件中调用，以解锁 iPhone Safari 音频播放 */
export function unlockAudio(): void {
  const ctx = getCtx()
  if (!ctx) return
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {})
  }
  try {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    gain.gain.value = 0.0001
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start()
    osc.stop(ctx.currentTime + 0.01)
  } catch {
    // ignore
  }
}

/** 必须在用户点击事件中调用，以解锁 iPhone Safari 中文语音合成 */
export function unlockSpeech(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  try {
    const synth = window.speechSynthesis
    synth.getVoices()
    const utter = new SpeechSynthesisUtterance(' ')
    utter.lang = 'zh-CN'
    utter.volume = 0
    utter.rate = 2
    synth.speak(utter)
  } catch {
    // ignore
  }
}

export function stopSpeech(): void {
  if (speechTimer) {
    clearTimeout(speechTimer)
    speechTimer = 0
  }
  if (typeof window !== 'undefined') {
    window.__onAndroidTtsDone = undefined
    try {
      window.AndroidNative?.stopSpeak?.()
    } catch {
      // ignore
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel()
      } catch {
        // ignore
      }
    }
  }
}

/** 语音播报：姓名 + 成绩（未关联名单时播报座号 + 成绩），支持播报完成回调及 iOS 安全兜底超时，返回取消函数 */
export function speakScore(
  name: string | undefined,
  seat: number,
  score: number,
  onEnd?: () => void,
): () => void {
  stopSpeech()

  let done = false
  let finishTimer = 0
  let safetyTimer = 0

  const finish = (delayMs = 0) => {
    if (done) return
    done = true
    if (safetyTimer) {
      clearTimeout(safetyTimer)
      safetyTimer = 0
    }
    if (onEnd) {
      finishTimer = window.setTimeout(onEnd, delayMs)
    }
  }

  const cancel = () => {
    done = true
    if (finishTimer) {
      clearTimeout(finishTimer)
      finishTimer = 0
    }
    if (safetyTimer) {
      clearTimeout(safetyTimer)
      safetyTimer = 0
    }
    stopSpeech()
  }

  if (!hasAndroidTts() && (typeof window === 'undefined' || !('speechSynthesis' in window))) {
    if (onEnd) {
      finishTimer = setTimeout(() => {
        if (!done) {
          done = true
          onEnd()
        }
      }, 1800)
    }
    return cancel
  }

  const who = name?.trim() ? name.trim() : `${seat}号`
  const scoreText = Number.isInteger(score) ? String(score) : String(score)
  const text = `${who}，${scoreText}分`

  // iOS Safari 静音键开启或部分系统版本下 onend 可能不触发，加安全兜底超时确保不卡死
  const maxWaitMs = Math.max(2600, text.length * 350 + 1400)
  safetyTimer = window.setTimeout(() => finish(0), maxWaitMs)

  speechTimer = window.setTimeout(() => {
    speechTimer = 0
    if (done) return
    if (hasAndroidTts()) {
      try {
        window.__onAndroidTtsDone = () => {
          window.__onAndroidTtsDone = undefined
          finish(350)
        }
        const started = window.AndroidNative!.speak!(text)
        if (started !== false) {
          return
        }
        window.__onAndroidTtsDone = undefined
      } catch {
        window.__onAndroidTtsDone = undefined
      }
      // 原生 TTS 未就绪或设备缺失语音引擎时，自动降级尝试 WebView speechSynthesis
    }
    try {
      const synth = window.speechSynthesis
      const utter = new SpeechSynthesisUtterance(text)
      utter.lang = 'zh-CN'
      utter.rate = 1.05
      utter.pitch = 1
      const voices = synth.getVoices()
      const zhVoice =
        voices.find((v) => /zh[-_]?CN/i.test(v.lang)) ||
        voices.find((v) => /^zh/i.test(v.lang))
      if (zhVoice) utter.voice = zhVoice
      utter.onend = () => finish(350)
      utter.onerror = () => finish(600)
      synth.speak(utter)
    } catch {
      finish(600)
    }
  }, 120)

  return cancel
}

function playTone(
  freqs: number[],
  durationSec: number,
  type: OscillatorType = 'sine',
  vol = 0.22,
): void {
  const ctx = getCtx()
  if (!ctx) return
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {})
  }
  const now = ctx.currentTime
  freqs.forEach((f, idx) => {
    const start = now + idx * (durationSec * 0.9)
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(f, start)
    gain.gain.setValueAtTime(0.001, start)
    gain.gain.exponentialRampToValueAtTime(vol, start + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.001, start + durationSec)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(start)
    osc.stop(start + durationSec + 0.02)
  })
}

/** 扫卡成功：“叮~”清脆双音 */
export function playSuccessBeep(): void {
  playTone([880, 1318.5], 0.11, 'sine', 0.22)
}

/** 异常暂停复核：低沉双短音提醒 */
export function playWarningBeep(): void {
  playTone([440, 330], 0.14, 'triangle', 0.24)
}
