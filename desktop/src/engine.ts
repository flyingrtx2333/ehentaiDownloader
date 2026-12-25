import type { EngineResponse } from './types'

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

const pending = new Map<string, Pending>()
let listenerReady: Promise<() => void> | null = null

export function isTauri() {
  return '__TAURI_INTERNALS__' in window
}

// Resolves a cached thumbnail file name to the shell's custom URI scheme
// (`thumb://localhost/...` on macOS/Linux, `http://thumb.localhost/...` on Windows).
export function thumbnailUrl(file: string): string {
  if (!isTauri()) return ''
  const convert = (window as unknown as { __TAURI_INTERNALS__?: { convertFileSrc?: (path: string, protocol?: string) => string } }).__TAURI_INTERNALS__?.convertFileSrc
  if (typeof convert === 'function') return convert(file, 'thumb')
  const encoded = encodeURIComponent(file)
  return /Windows/i.test(navigator.userAgent) ? `http://thumb.localhost/${encoded}` : `thumb://localhost/${encoded}`
}

function ensureListener() {
  if (!listenerReady) {
    listenerReady = import('@tauri-apps/api/event').then(({ listen }) =>
      listen<EngineResponse>('engine-response', (event) => {
        const payload = event.payload
        const entry = pending.get(payload.requestId)
        if (!entry) return
        pending.delete(payload.requestId)
        if (payload.ok) entry.resolve(payload.data)
        else entry.reject(new Error(payload.error ?? '请求失败。'))
      }),
    )
  }
  return listenerReady
}

export async function engineRequest<T>(action: string, payload: object, timeoutMs = 20000): Promise<T> {
  if (!isTauri()) throw new Error('当前是浏览器预览；请使用 Tauri 桌面壳执行本地请求。')
  await ensureListener()
  const requestId = crypto.randomUUID()
  const { invoke } = await import('@tauri-apps/api/core')
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      if (!pending.has(requestId)) return
      pending.delete(requestId)
      reject(new Error('请求超时：站点或当前网络响应过慢，请重试或检查代理设置。'))
    }, timeoutMs)
    const settle = (fn: (value?: unknown) => void) => (value?: unknown) => {
      window.clearTimeout(timer)
      fn(value)
    }
    pending.set(requestId, {
      resolve: settle(resolve as (value: unknown) => void),
      reject: settle(reject as (reason: unknown) => void) as (error: Error) => void,
    })
    invoke('engine_request', { action, requestId, payload }).catch((error) => {
      window.clearTimeout(timer)
      pending.delete(requestId)
      reject(error instanceof Error ? error : new Error(String(error)))
    })
  })
}
