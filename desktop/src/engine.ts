import type { EngineResponse } from './types'

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

const pending = new Map<string, Pending>()
let listenerReady: Promise<() => void> | null = null

export function isTauri() {
  return '__TAURI_INTERNALS__' in window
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

export async function engineRequest<T>(action: string, payload: object): Promise<T> {
  if (!isTauri()) throw new Error('当前是浏览器预览；请使用 Tauri 桌面壳执行本地请求。')
  await ensureListener()
  const requestId = crypto.randomUUID()
  const { invoke } = await import('@tauri-apps/api/core')
  return new Promise<T>((resolve, reject) => {
    pending.set(requestId, { resolve: resolve as (value: unknown) => void, reject })
    invoke('engine_request', { action, requestId, payload }).catch((error) => {
      pending.delete(requestId)
      reject(error instanceof Error ? error : new Error(String(error)))
    })
  })
}
