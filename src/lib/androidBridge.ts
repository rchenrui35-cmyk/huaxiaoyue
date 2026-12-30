export interface AndroidNativeBridge {
  speak?: (text: string) => boolean
  stopSpeak?: () => void
  shareFile?: (base64: string, filename: string, mimeType: string) => boolean
}

declare global {
  interface Window {
    AndroidNative?: AndroidNativeBridge
    __onAndroidTtsDone?: () => void
  }
}

export function hasAndroidTts(): boolean {
  return typeof window !== 'undefined' && typeof window.AndroidNative?.speak === 'function'
}

export function hasAndroidShare(): boolean {
  return typeof window !== 'undefined' && typeof window.AndroidNative?.shareFile === 'function'
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const idx = result.indexOf(',')
      resolve(idx >= 0 ? result.slice(idx + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('文件编码失败'))
    reader.readAsDataURL(blob)
  })
}
