import { FormEvent, memo, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight, Clock3, Compass,
  Copy, Download, FileOutput, Flame, FolderOpen, Globe, HardDrive, LoaderCircle, LogIn, LogOut,
  Maximize2, Minimize2, Monitor, Moon, Network, PanelLeft, PanelRight,
  Plus, RefreshCw, Search, Settings2, Star, Sun, X,
} from 'lucide-react'
import type {
  AppSettings, BridgeEvent, GalleryDetail, GalleryItem, GalleryListResult, LoginEvent,
  ReaderPageResult, SiteId, Task,
} from './types'
import { restoreTaskTitle } from './taskTitle'
import { engineRequest, isTauri, thumbnailUrl } from './engine'
import Brand from './Brand'

type DesktopAppProps = {
  defaultSavePath: string
  shellClassName?: string
  platform?: 'mac' | 'windows'
  useSystemDownloadDir?: boolean
}

type SessionSnapshot = { tasks?: Task[]; logs?: string[] }
type SectionKey = 'browse' | 'downloads' | 'pdf' | 'history' | 'settings'
type BrowseTab = 'popular' | 'latest' | 'favorites'
type LoadBrowseOptions = {
  tab?: BrowseTab
  q?: string
  category?: string
  rating?: string
  fav?: string
  cursor?: string | null
  stack?: (string | null)[]
  index?: number
  force?: boolean
}
type ThemeMode = 'system' | 'light' | 'dark'
type TaskFilter = 'all' | 'running' | 'completed' | 'failed'
type ReaderFit = 'contain' | 'width'
type ReaderState = {
  gallery: GalleryDetail
  index: number
  dataUrl?: string
  loading: boolean
  error?: string
}

const CATEGORY_NAMES = [
  'Doujinshi', 'Manga', 'Artist CG', 'Game CG', 'Western',
  'Non-H', 'Image Set', 'Cosplay', 'Asian Porn', 'Misc',
]

function id() {
  return crypto.randomUUID()
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function statusLabel(task: Task) {
  const labels = { running: '下载中', completed: '已完成', failed: '需要处理', cancelled: '已取消' }
  return labels[task.status]
}

function SvgProgressRing({ value, status }: { value: number; status: Task['status'] }) {
  const clamped = Math.max(0, Math.min(100, value))
  const size = 112
  const stroke = 7
  const radius = (size - stroke) / 2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clamped / 100)

  return (
    <div className={`progress-ring ${status}`} role="progressbar" aria-valuenow={Math.round(clamped)} aria-valuemin={0} aria-valuemax={100}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="ring-track" cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} />
        <circle
          className="ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={stroke}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          strokeLinecap="round"
        />
      </svg>
      <div className="ring-center">
        <strong>{Math.round(clamped)}</strong>
        <span>%</span>
      </div>
    </div>
  )
}

type ThumbnailResult = { url: string; file?: string; dataUrl?: string }
const THUMB_CACHE_LIMIT = 240
const THUMB_CONCURRENCY = 8
const thumbCache = new Map<string, string>()
let activeThumbFetches = 0
const thumbQueue: Array<() => void> = []
// Circuit breaker: when several direct WebView loads in a row fail or stall,
// stop trying direct first for new covers and go straight to the proxy engine.
let consecutiveDirectCoverFails = 0

function enqueueThumbFetch<T>(task: () => Promise<T>): { promise: Promise<T>; cancel: () => void } {
  let cancelled = false
  let started = false
  let removeFromQueue: (() => void) | null = null
  const promise = new Promise<T>((resolve, reject) => {
    const run = () => {
      if (cancelled) return
      started = true
      activeThumbFetches += 1
      task()
        .then((value) => { if (!cancelled) resolve(value) })
        .catch((error) => { if (!cancelled) reject(error) })
        .finally(() => {
          activeThumbFetches -= 1
          const next = thumbQueue.shift()
          if (next) next()
        })
    }
    if (activeThumbFetches < THUMB_CONCURRENCY) run()
    else {
      thumbQueue.push(run)
      removeFromQueue = () => {
        const idx = thumbQueue.indexOf(run)
        if (idx >= 0) thumbQueue.splice(idx, 1)
      }
    }
  })
  return {
    promise,
    cancel: () => {
      if (cancelled) return
      cancelled = true
      if (!started && removeFromQueue) removeFromQueue()
    },
  }
}

function setThumbCache(key: string, dataUrl: string) {
  if (thumbCache.size >= THUMB_CACHE_LIMIT) {
    const oldest = thumbCache.keys().next().value
    if (oldest) thumbCache.delete(oldest)
  }
  thumbCache.set(key, dataUrl)
}

const BROWSE_CACHE_TTL = 5 * 60 * 1000
const BROWSE_CACHE_STALE_LIMIT = 24 * 60 * 60 * 1000
const BROWSE_STORAGE_KEY = 'manga-desk.popular.cache'
type BrowseCacheEntry = { at: number; data: GalleryListResult }
const browseCache = new Map<string, BrowseCacheEntry>()

function readBrowseCache(key: string, includeStale = false): BrowseCacheEntry | null {
  let entry = browseCache.get(key) ?? null
  if (!entry) {
    try {
      const raw = localStorage.getItem(BROWSE_STORAGE_KEY)
      if (raw) {
        const stored = JSON.parse(raw) as { v?: number; key?: string; at?: number; data?: GalleryListResult }
        if (stored.v === 2 && stored.key === key && typeof stored.at === 'number' && stored.data?.galleries) {
          entry = { at: stored.at, data: stored.data }
          browseCache.set(key, entry)
        }
      }
    } catch { /* ignore storage errors */ }
  }
  if (!entry) return null
  const limit = includeStale ? BROWSE_CACHE_STALE_LIMIT : BROWSE_CACHE_TTL
  if (Date.now() - entry.at > limit) {
    browseCache.delete(key)
    return null
  }
  return entry
}

function writeBrowseCache(key: string, data: GalleryListResult) {
  if (browseCache.size >= 8) {
    const oldest = browseCache.keys().next().value
    if (oldest) browseCache.delete(oldest)
  }
  const entry = { at: Date.now(), data }
  browseCache.set(key, entry)
  try {
    localStorage.setItem(BROWSE_STORAGE_KEY, JSON.stringify({ v: 2, key, ...entry }))
  } catch { /* ignore quota errors */ }
}

const CoverImage = memo(function CoverImage({
  src,
  alt,
  useProxy,
  connection,
}: {
  src?: string
  alt: string
  useProxy: boolean
  connection: { site: SiteId; cookie: string; proxy_host: string; proxy_port: string }
}) {
  const cacheKey = src
    ? `${connection.site}|${connection.proxy_host}:${connection.proxy_port}|${src}`
    : ''
  const rootRef = useRef<HTMLDivElement | null>(null)
  const directTimerRef = useRef<number | null>(null)
  const nearRef = useRef(false)
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === 'undefined')
  const [stage, setStage] = useState<'direct' | 'engine'>(() => (
    useProxy && consecutiveDirectCoverFails >= 5 ? 'engine' : 'direct'
  ))
  const [retryTick, setRetryTick] = useState(0)
  const [engineUrl, setEngineUrl] = useState<string>(() => (
    stage === 'engine' && src ? thumbCache.get(cacheKey) ?? '' : ''
  ))
  const [loadedSrc, setLoadedSrc] = useState('')
  const [failed, setFailed] = useState(false)

  // Derived instead of effect-set state: switching src/stage never mounts an
  // <img> only to unmount it on the next effect pass.
  const resolved = !src
    ? ''
    : stage === 'direct'
      ? (nearViewport ? src : '')
      : engineUrl
  const loaded = Boolean(resolved) && loadedSrc === resolved

  useEffect(() => {
    nearRef.current = nearViewport
  }, [nearViewport])

  // Only fetch covers close to the visible area. Once near, keep them mounted
  // so scrolling back never causes an unload/reload flash.
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      nearRef.current = true
      setNearViewport(true)
      return
    }
    const node = rootRef.current
    if (!node) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        nearRef.current = true
        setNearViewport(true)
        observer.disconnect()
      }
    }, { rootMargin: '480px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [src])

  // Reset state only when the underlying cover URL actually changes (not on mount).
  const prevCacheKeyRef = useRef(cacheKey)
  useEffect(() => {
    if (prevCacheKeyRef.current === cacheKey) return
    prevCacheKeyRef.current = cacheKey
    setFailed(false)
    setEngineUrl('')
    setStage(useProxy && consecutiveDirectCoverFails >= 5 ? 'engine' : 'direct')
  }, [cacheKey, useProxy])

  // Fall back to the Python engine only if a near-viewport direct load stalls
  // for 15s. Loaded covers never fall back.
  useEffect(() => {
    if (directTimerRef.current !== null) {
      window.clearTimeout(directTimerRef.current)
      directTimerRef.current = null
    }
    if (stage !== 'direct' || !src || !nearViewport || loaded) return
    directTimerRef.current = window.setTimeout(() => {
      directTimerRef.current = null
      consecutiveDirectCoverFails += 1
      if (nearRef.current) setStage('engine')
    }, 15000)
    return () => {
      if (directTimerRef.current !== null) {
        window.clearTimeout(directTimerRef.current)
        directTimerRef.current = null
      }
    }
  }, [stage, src, nearViewport, loaded, retryTick])

  useEffect(() => {
    if (stage !== 'engine' || !src || !nearViewport) return
    const cached = thumbCache.get(cacheKey)
    if (cached) {
      setEngineUrl(cached)
      return
    }
    let cancelled = false
    const handle = enqueueThumbFetch(() => engineRequest<ThumbnailResult>('thumbnail', { url: src, ...connection }, 25000))
    handle.promise
      .then((data) => {
        if (cancelled) return
        const next = data?.file ? thumbnailUrl(data.file) : (data?.dataUrl ?? '')
        if (next) {
          setThumbCache(cacheKey, next)
          setEngineUrl(next)
        } else {
          setFailed(true)
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      handle.cancel()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, stage, cacheKey, nearViewport, retryTick])

  const handleDirectFail = () => {
    consecutiveDirectCoverFails += 1
    setStage('engine')
  }

  const handleRetry = () => {
    setFailed(false)
    setEngineUrl('')
    consecutiveDirectCoverFails = 0
    if (stage === 'direct') setRetryTick((n) => n + 1)
    else setStage('direct')
  }

  if (!src || failed) {
    return (
      <div
        ref={rootRef}
        className="thumb-placeholder"
        title={src ? '封面无法加载，点击重试' : undefined}
      >
        <BookOpen size={22} />
        <span>{src ? '封面加载失败' : '暂无封面'}</span>
        {src && (
          <button
            type="button"
            className="glass-pill-button compact"
            onClick={(event) => { event.stopPropagation(); handleRetry() }}
          >
            重试
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="cover-frame" ref={rootRef}>
      {resolved && (
        <img
          src={resolved}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={loaded ? 'cover-img is-loaded' : 'cover-img'}
          onLoad={() => {
            if (stage === 'direct') consecutiveDirectCoverFails = 0
            setLoadedSrc(resolved)
          }}
          onError={() => {
            if (stage === 'direct') handleDirectFail()
            else setFailed(true)
          }}
        />
      )}
    </div>
  )
})

function TaskStatusIcon({ status }: { status: Task['status'] }) {
  if (status === 'running') return <span className="status-badge-icon running"><LoaderCircle size={14} className="spin" /></span>
  if (status === 'completed') return <span className="status-badge-icon completed"><Check size={14} strokeWidth={2.5} /></span>
  if (status === 'failed') return <span className="status-badge-icon failed"><AlertCircle size={14} /></span>
  return <span className="status-badge-icon cancelled"><X size={13} strokeWidth={2.5} /></span>
}

type SelectOption = { value: string; label: string }

function GlassSelect({
  value,
  options,
  onChange,
  ariaLabel,
  grow = false,
}: {
  value: string
  options: SelectOption[]
  onChange: (value: string) => void
  ariaLabel: string
  grow?: boolean
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const selected = options.find((opt) => opt.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={rootRef} className={grow ? 'glass-select grow' : 'glass-select'}>
      <button
        type="button"
        className={open ? 'glass-select-trigger open' : 'glass-select-trigger'}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{selected?.label}</span>
        <ChevronDown size={14} className="glass-select-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="glass-select-menu" role="listbox" aria-label={ariaLabel}>
          {options.map((opt) => {
            const active = opt.value === value
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                className={active ? 'glass-select-option active' : 'glass-select-option'}
                onClick={() => {
                  onChange(opt.value)
                  setOpen(false)
                }}
              >
                <span className="glass-select-check">{active ? <Check size={13} strokeWidth={2.5} /> : null}</span>
                <span>{opt.label}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function isWindowsPath(path: string) {
  return /^[A-Za-z]:\\/.test(path)
}

function readThemeMode(): ThemeMode {
  try {
    const saved = localStorage.getItem('manga-desk.theme')
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
  } catch {
    // Ignore storage access errors in restricted previews.
  }
  return 'system'
}

const SEARCH_HISTORY_KEY = 'manga-desk.search-history'
const SEARCH_HISTORY_LIMIT = 20

function readSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, SEARCH_HISTORY_LIMIT)
  } catch {
    return []
  }
}

function saveSearchHistory(items: string[]) {
  try { localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(items)) } catch { /* ignore storage errors */ }
}

export default function DesktopApp({
  defaultSavePath,
  shellClassName,
  platform = 'windows',
  useSystemDownloadDir = false,
}: DesktopAppProps) {
  const defaultSettings: AppSettings = {
    savePath: defaultSavePath, proxyEnabled: false, proxyHost: '127.0.0.1', proxyPort: '7890', generatePdf: true, pdfAuthor: '',
    site: 'e-hentai', cookie: '',
  }
  const [section, setSection] = useState<SectionKey>('browse')
  const [themeMode, setThemeMode] = useState<ThemeMode>(readThemeMode)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(true)
  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all')
  const [historyQuery, setHistoryQuery] = useState('')
  const [copiedLogs, setCopiedLogs] = useState(false)

  const [settings, setSettings] = useState<AppSettings>(() => {
    try {
      const saved = localStorage.getItem('manga-desk.settings')
      if (!saved) return defaultSettings
      const parsed = JSON.parse(saved) as Partial<AppSettings>
      return {
        ...defaultSettings,
        ...parsed,
        proxyEnabled: typeof parsed.proxyEnabled === 'boolean'
          ? parsed.proxyEnabled
          : Boolean((parsed.proxyHost ?? '').trim()),
      }
    } catch {
      return defaultSettings
    }
  })
  const [url, setUrl] = useState('')
  const [folderName, setFolderName] = useState('')
  const [pdfFolder, setPdfFolder] = useState('')
  const [pdfName, setPdfName] = useState('')
  const [tasks, setTasks] = useState<Task[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [sessionReady, setSessionReady] = useState(!isTauri())

  const [browseTab, setBrowseTab] = useState<BrowseTab>('popular')
  const [query, setQuery] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [searchHistory, setSearchHistory] = useState<string[]>(readSearchHistory)
  const [selectedCategory, setSelectedCategory] = useState('')
  const [minRating, setMinRating] = useState('0')
  const [favcat, setFavcat] = useState('0')
  const [results, setResults] = useState<GalleryItem[]>([])
  const [totalText, setTotalText] = useState('')
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const [cursorIndex, setCursorIndex] = useState(0)
  const [browseLoading, setBrowseLoading] = useState(false)
  const [browseError, setBrowseError] = useState('')
  const [browseInitialized, setBrowseInitialized] = useState(false)

  const [detail, setDetail] = useState<GalleryDetail | null>(null)
  const [detailCover, setDetailCover] = useState<string | undefined>(undefined)
  const [detailLoading, setDetailLoading] = useState(false)
  const [reader, setReader] = useState<ReaderState | null>(null)
  const [readerFit, setReaderFit] = useState<ReaderFit>('contain')
  const [readerHudVisible, setReaderHudVisible] = useState(true)
  const [jumpValue, setJumpValue] = useState('1')
  const [loginPending, setLoginPending] = useState(false)
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginError, setLoginError] = useState('')

  const browseRequest = useRef(0)
  const browseBootstrapped = useRef(false)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const detailRequest = useRef(0)
  const readerRequest = useRef(0)
  const hudTimer = useRef<number | null>(null)
  const readerPrefetchTimer = useRef<number | null>(null)
  const readerPrefetched = useRef(new Set<string>())
  const nativeRuntime = isTauri()

  const selectedTask = useMemo(() => tasks.find((task) => task.id === selectedId) ?? tasks[0], [tasks, selectedId])
  const activeCount = useMemo(() => tasks.filter((task) => task.status === 'running').length, [tasks])
  const completedCount = useMemo(() => tasks.filter((task) => task.status === 'completed').length, [tasks])
  const failedCount = useMemo(() => tasks.filter((task) => task.status === 'failed' || task.status === 'cancelled').length, [tasks])
  const filteredTasks = useMemo(() => {
    if (taskFilter === 'all') return tasks
    if (taskFilter === 'failed') return tasks.filter((task) => task.status === 'failed' || task.status === 'cancelled')
    return tasks.filter((task) => task.status === taskFilter)
  }, [tasks, taskFilter])
  const historyTasks = useMemo(() => {
    const q = historyQuery.trim().toLowerCase()
    if (!q) return tasks
    return tasks.filter((task) => {
      const restored = restoreTaskTitle(task)
      return restored.title.toLowerCase().includes(q)
        || (task.detail ?? '').toLowerCase().includes(q)
        || (task.outputPath ?? '').toLowerCase().includes(q)
    })
  }, [tasks, historyQuery])
  const effectiveProxyHost = settings.proxyEnabled ? settings.proxyHost.trim() : ''
  const effectiveProxyPort = settings.proxyEnabled ? settings.proxyPort : ''
  const proxyActive = Boolean(effectiveProxyHost)
  const hasCookie = Boolean(settings.cookie.trim())
  const showInspector = (section === 'downloads' || section === 'history') && inspectorOpen

  const connection = useMemo(() => ({
    site: settings.site, cookie: settings.cookie,
    proxy_host: effectiveProxyHost, proxy_port: effectiveProxyPort,
  }), [settings.site, settings.cookie, effectiveProxyHost, effectiveProxyPort])
  const connectionRef = useRef(connection)
  connectionRef.current = connection

  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const resolved = themeMode === 'system' ? (media.matches ? 'dark' : 'light') : themeMode
      root.dataset.theme = resolved
      root.dataset.themeMode = themeMode
    }
    apply()
    try { localStorage.setItem('manga-desk.theme', themeMode) } catch { /* ignore */ }
    if (themeMode === 'system') {
      media.addEventListener('change', apply)
      return () => media.removeEventListener('change', apply)
    }
  }, [themeMode])

  useEffect(() => {
    try { localStorage.setItem('manga-desk.settings', JSON.stringify(settings)) } catch { /* ignore */ }
  }, [settings])

  useEffect(() => {
    if (!useSystemDownloadDir || !nativeRuntime || (settings.savePath && !isWindowsPath(settings.savePath))) return
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<string>('default_download_dir'))
      .then((path) => setSettings((current) => current.savePath && !isWindowsPath(current.savePath) ? current : { ...current, savePath: path }))
      .catch((error) => setLogs((items) => [...items, `无法获取默认下载目录：${String(error)}`]))
  }, [nativeRuntime, settings.savePath, useSystemDownloadDir])

  useEffect(() => {
    if (!nativeRuntime) return
    const loadSession = async () => {
      const { invoke } = await import('@tauri-apps/api/core')
      try {
        const snapshot = await invoke<SessionSnapshot>('load_session')
        const restoredTasks = Array.isArray(snapshot.tasks) ? snapshot.tasks.map((task) => task.status === 'running'
          ? { ...task, status: 'cancelled' as const, detail: '上次关闭时未完成。' }
          : task).map(restoreTaskTitle) : []
        setTasks(restoredTasks)
        setLogs(Array.isArray(snapshot.logs) ? snapshot.logs.slice(-200) : [])
        setSelectedId(restoredTasks[0]?.id ?? '')
      } catch (error) {
        setLogs((items) => [...items.slice(-199), `无法读取会话记录：${String(error)}`])
      } finally {
        setSessionReady(true)
      }
    }
    void loadSession()
  }, [nativeRuntime])

  useEffect(() => {
    if (!nativeRuntime || !sessionReady) return
    const timer = window.setTimeout(() => {
      void import('@tauri-apps/api/core').then(({ invoke }) => invoke('save_session', {
        session: { version: 1, tasks, logs: logs.slice(-200) },
      })).catch((error) => {
        const message = `无法保存会话记录：${String(error)}`
        setLogs((items) => items[items.length - 1] === message ? items : [...items.slice(-199), message])
      })
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [logs, nativeRuntime, sessionReady, tasks])

  useEffect(() => {
    if (!nativeRuntime) return
    let unlisten: (() => void) | undefined
    let disposed = false
    void import('@tauri-apps/api/event').then(({ listen }) => listen<BridgeEvent>('task-event', (event) => {
      const payload = event.payload
      if (payload.type === 'log' && payload.message) {
        const msg = payload.message
        setLogs((items) => items[items.length - 1] === msg ? items : [...items.slice(-199), msg])
      }
      if (!payload.taskId) return
      const taskId = payload.taskId
      setTasks((items) => {
        if (!items.some((task) => task.id === taskId)) return items
        const next = items.map((task) => {
          if (task.id !== taskId) return task
          if (payload.type === 'metadata' && payload.title && payload.title !== task.title) {
            return { ...task, title: payload.title }
          }
          if (payload.type === 'progress') {
            if (task.status === 'cancelled') return task
            const progress = payload.progress ?? task.progress
            const detail = payload.status ?? task.detail
            const success = payload.success ?? task.success
            const failed = payload.failed ?? task.failed
            const total = payload.total ?? task.total
            if (task.status === 'running' && task.progress === progress && task.detail === detail
              && task.success === success && task.failed === failed && task.total === total) {
              return task
            }
            return { ...task, status: 'running' as const, progress, detail, success, failed, total }
          }
          if (payload.type === 'completed') {
            const status = payload.status === 'completed' ? 'completed' as const
              : payload.status === 'cancelled' ? 'cancelled' as const : 'failed' as const
            return restoreTaskTitle({
              ...task, status,
              progress: status === 'completed' ? 100 : task.progress,
              detail: payload.error ?? (status === 'completed' ? '任务已完成。' : status === 'cancelled' ? '已停止任务。' : '任务未完成。'),
              outputPath: payload.outputPath,
            })
          }
          return task
        })
        return next.every((item, index) => item === items[index]) ? items : next
      })
    }).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    }))
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [nativeRuntime])

  useEffect(() => {
    if (!reader) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { closeReader(); return }
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if (event.key === 'ArrowRight') { event.preventDefault(); revealReaderHud(); void stepReader(1) }
      if (event.key === 'ArrowLeft') { event.preventDefault(); revealReaderHud(); void stepReader(-1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (!detail && !detailLoading) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !reader) closeDetail()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detail, detailLoading, reader])

  useEffect(() => {
    if (!nativeRuntime) return
    let unlisten: (() => void) | undefined
    let disposed = false
    void import('@tauri-apps/api/event').then(({ listen }) => listen<LoginEvent>('login-event', (event) => {
      const payload = event.payload
      if (payload.status === 'success' && payload.cookie) {
        void finishLogin(payload.cookie)
      } else if (payload.status === 'cancelled') {
        setLoginPending(false)
        setLoginBusy(false)
      } else if (payload.status === 'error') {
        setLoginPending(false)
        setLoginBusy(false)
        setLoginError(payload.error || '登录失败，请重试。')
      }
    })).then((fn) => {
      if (disposed) fn()
      else unlisten = fn
    })
    return () => {
      disposed = true
      unlisten?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeRuntime])

  const previousHasCookie = useRef(hasCookie)
  useEffect(() => {
    const wasLoggedIn = previousHasCookie.current
    previousHasCookie.current = hasCookie
    if (!nativeRuntime || wasLoggedIn || !hasCookie) return
    if (section === 'browse' && browseTab === 'favorites' && !activeQuery) {
      void loadBrowse({ tab: 'favorites', q: '', fav: favcat, cursor: null, stack: [null], index: 0 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasCookie])

  useEffect(() => {
    if (!nativeRuntime || browseBootstrapped.current) return
    browseBootstrapped.current = true
    void loadBrowse({ tab: 'popular', q: '', category: '', rating: '0', cursor: null, stack: [null], index: 0 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeRuntime])

  useEffect(() => {
    return () => {
      if (hudTimer.current !== null) window.clearTimeout(hudTimer.current)
      if (readerPrefetchTimer.current !== null) window.clearTimeout(readerPrefetchTimer.current)
    }
  }, [])

  function revealReaderHud() {
    setReaderHudVisible(true)
    if (hudTimer.current !== null) window.clearTimeout(hudTimer.current)
    hudTimer.current = window.setTimeout(() => {
      const active = document.activeElement
      if (active && active.tagName === 'INPUT') return
      setReaderHudVisible(false)
    }, 2600)
  }

  function cycleTheme() {
    setThemeMode((current) => current === 'system' ? 'light' : current === 'light' ? 'dark' : 'system')
  }

  async function finishLogin(rawCookie: string) {
    const conn = connectionRef.current
    setLoginBusy(true)
    setLoginError('')
    let finalCookie = rawCookie
    try {
      const result = await engineRequest<{ cookie: string }>('login', {
        site: conn.site, proxy_host: conn.proxy_host, proxy_port: conn.proxy_port, cookie: rawCookie,
      })
      if (result && typeof result.cookie === 'string' && result.cookie.trim()) {
        finalCookie = result.cookie.trim()
      }
      setLogs((items) => [...items.slice(-199), '账号登录成功。'])
    } catch (error) {
      setLoginError(`已获取登录凭证，但站点校验失败：${errorMessage(error)}`)
      setLogs((items) => [...items.slice(-199), `登录校验失败：${errorMessage(error)}`])
    } finally {
      setSettings((current) => ({ ...current, cookie: finalCookie }))
      setLoginPending(false)
      setLoginBusy(false)
    }
  }

  async function startLogin() {
    if (!nativeRuntime) {
      setLoginError('请在桌面应用中使用账号登录。')
      return
    }
    setLoginError('')
    setLoginPending(true)
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('open_login_window')
    } catch (error) {
      setLoginPending(false)
      setLoginError(errorMessage(error))
    }
  }

  async function cancelLogin() {
    setLoginPending(false)
    setLoginBusy(false)
    if (!nativeRuntime) return
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke('close_login_window')
    } catch {
      // The login window may already be closed.
    }
  }

  async function logout() {
    setLoginError('')
    if (nativeRuntime) {
      try {
        const { invoke } = await import('@tauri-apps/api/core')
        await invoke('clear_login_cookies')
      } catch {
        // Clearing the embedded browser cookies is best-effort.
      }
    }
    setSettings((current) => ({ ...current, cookie: '' }))
    setLogs((items) => [...items.slice(-199), '已退出账号。'])
    browseRequest.current += 1
    setBrowseLoading(false)
    setBrowseInitialized(false)
    setResults([])
    setNextCursor(null)
    setTotalText('')
    setBrowseError('')
    setCursors([null])
    setCursorIndex(0)
    if (browseTab === 'favorites') setBrowseTab('popular')
  }

  async function startTask(task: Task, action: 'download' | 'pdf', payload: object) {
    setTasks((items) => [task, ...items])
    setSelectedId(task.id)
    setInspectorOpen(true)
    setLogs((items) => [...items, action === 'download' ? '已创建下载任务。' : '已创建 PDF 任务。'])
    if (!nativeRuntime) {
      setLogs((items) => [...items, '当前是浏览器预览；请使用 Tauri 桌面壳执行本地任务。'])
      return
    }
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      await invoke('start_task', { action, payload: { ...payload, task_id: task.id } })
    } catch (error) {
      setTasks((items) => items.map((item) => item.id === task.id ? { ...item, status: 'failed', detail: String(error) } : item))
      setLogs((items) => [...items, `启动失败：${String(error)}`])
    }
  }

  function submitDownload(event: FormEvent) {
    event.preventDefault()
    const trimmedUrl = url.trim()
    if (!trimmedUrl) return
    const taskId = id()
    void startTask({
      id: taskId, kind: 'download', status: 'running', title: folderName.trim() || '正在识别作品标题', url: trimmedUrl,
      progress: 0, success: 0, failed: 0, total: 0, detail: '正在连接…', createdAt: new Date().toISOString(),
    }, 'download', {
      url: trimmedUrl, save_path: settings.savePath, folder_name: folderName,
      proxy_host: effectiveProxyHost, proxy_port: effectiveProxyPort,
      generate_pdf: settings.generatePdf, pdf_author: settings.pdfAuthor,
      site: settings.site, cookie: settings.cookie,
    })
    setUrl('')
    setFolderName('')
  }

  function submitPdf(event: FormEvent) {
    event.preventDefault()
    const taskId = id()
    void startTask({
      id: taskId, kind: 'pdf', status: 'running', title: pdfName.trim() || '生成 PDF',
      progress: 0, success: 0, failed: 0, total: 0, detail: '正在读取图片文件夹…', createdAt: new Date().toISOString(),
    }, 'pdf', { folder_path: pdfFolder, output_name: pdfName, author: settings.pdfAuthor })
    setSection('downloads')
  }

  async function cancelTaskById(taskId: string) {
    if (!nativeRuntime) return
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      await invoke('cancel_task', { taskId })
      setTasks((items) => items.map((task) => task.id === taskId ? { ...task, status: 'cancelled', detail: '已停止任务。' } : task))
    } catch (error) {
      setLogs((items) => [...items, `无法停止任务：${String(error)}`])
    }
  }

  async function openTaskOutput(path?: string) {
    if (!path || !nativeRuntime) return
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      await invoke('open_output', { path })
    } catch (error) {
      setLogs((items) => [...items, `无法打开输出位置：${String(error)}`])
    }
  }

  async function selectOrOpenTask(task: Task) {
    setSelectedId(task.id)
    setInspectorOpen(true)
    if (!task.outputPath || !nativeRuntime) return
    await openTaskOutput(task.outputPath)
  }

  async function copyLogs() {
    try {
      await navigator.clipboard.writeText(logs.join('\n'))
      setCopiedLogs(true)
      window.setTimeout(() => setCopiedLogs(false), 1800)
    } catch {
      // Clipboard may be unavailable in non-secure contexts.
    }
  }

  async function loadBrowse(options: LoadBrowseOptions = {}) {
    const tab = options.tab ?? browseTab
    const q = (options.q ?? activeQuery).trim()
    const category = options.category ?? selectedCategory
    const rating = options.rating ?? minRating
    const fav = options.fav ?? favcat
    const cursor = options.cursor === undefined ? null : options.cursor
    const stack = options.stack ?? [null]
    const index = options.index ?? 0

    const token = ++browseRequest.current
    setBrowseInitialized(true)
    setBrowseLoading(true)
    setBrowseError('')

    let displayedCached = false
    let popularCacheKey = ''
    try {
      let action: 'popular' | 'search' | 'favorites'
      let payload: Record<string, unknown>

      if (q) {
        action = 'search'
        payload = {
          query: q,
          categories: category ? [category] : undefined,
          min_rating: Number(rating) || 0,
          cursor,
          ...connection,
        }
      } else if (tab === 'popular') {
        action = 'popular'
        payload = { ...connection }
      } else if (tab === 'latest') {
        action = 'search'
        payload = {
          query: '',
          categories: category ? [category] : undefined,
          min_rating: Number(rating) || 0,
          cursor,
          ...connection,
        }
      } else {
        action = 'favorites'
        payload = { favcat: Number(fav) || 0, cursor, ...connection }
      }

      popularCacheKey = action === 'popular'
        ? `popular|${connection.site}|${connection.cookie}|${connection.proxy_host}:${connection.proxy_port}`
        : ''
      if (popularCacheKey) {
        const cached = readBrowseCache(popularCacheKey, true)
        if (cached) {
          setResults(cached.data.galleries)
          setNextCursor(cached.data.nextCursor)
          setTotalText(cached.data.totalText ?? '')
          setCursors(stack)
          setCursorIndex(index)
          displayedCached = true
          // Fresh cache (< 5 min) serves instantly without a network round trip;
          // stale cache renders immediately while refreshing in background.
          if (!options.force && Date.now() - cached.at <= BROWSE_CACHE_TTL) {
            setBrowseLoading(false)
            return
          }
        }
      }

      const data = await engineRequest<GalleryListResult>(action, payload, 22000)
      if (browseRequest.current !== token) return
      if (popularCacheKey) writeBrowseCache(popularCacheKey, data)
      setResults(data.galleries)
      setNextCursor(data.nextCursor)
      setTotalText(data.totalText ?? '')
      setCursors(stack)
      setCursorIndex(index)
    } catch (error) {
      if (browseRequest.current !== token) return
      setBrowseError(errorMessage(error))
      if (!displayedCached) {
        setResults([])
        setNextCursor(null)
        setTotalText('')
        setCursors([null])
        setCursorIndex(0)
      }
    } finally {
      if (browseRequest.current === token) setBrowseLoading(false)
    }
  }

  function switchTab(tab: BrowseTab) {
    setBrowseTab(tab)
    setActiveQuery('')
    setQuery('')
    if (tab === 'popular') {
      setSelectedCategory('')
      setMinRating('0')
    }
    setBrowseError('')
    if (nativeRuntime) {
      if (tab === 'favorites' && !hasCookie) {
        browseRequest.current += 1
        setBrowseLoading(false)
        setResults([])
        setNextCursor(null)
        setTotalText('')
        setCursors([null])
        setCursorIndex(0)
        return
      }
      void loadBrowse({ tab, q: '', category: tab === 'popular' ? '' : selectedCategory, rating: tab === 'popular' ? '0' : minRating, cursor: null, stack: [null], index: 0 })
    } else {
      setResults([])
      setNextCursor(null)
      setTotalText('')
    }
  }

  function submitSearch(event: FormEvent) {
    event.preventDefault()
    const trimmed = query.trim()
    setActiveQuery(trimmed)
    if (trimmed) recordSearchHistory(trimmed)
    if (!trimmed && browseTab === 'favorites') {
      void loadBrowse({ tab: 'favorites', q: '', cursor: null, stack: [null], index: 0 })
      return
    }
    const targetTab: BrowseTab = trimmed ? 'latest' : (browseTab === 'popular' ? 'popular' : 'latest')
    if (trimmed && browseTab !== 'latest') setBrowseTab('latest')
    void loadBrowse({ tab: targetTab, q: trimmed, cursor: null, stack: [null], index: 0 })
  }

  function recordSearchHistory(term: string) {
    setSearchHistory((current) => {
      const next = [term, ...current.filter((item) => item.toLowerCase() !== term.toLowerCase())].slice(0, SEARCH_HISTORY_LIMIT)
      saveSearchHistory(next)
      return next
    })
  }

  function fillSearchFromHistory(term: string) {
    setQuery(term)
    searchInputRef.current?.focus()
    requestAnimationFrame(() => {
      const input = searchInputRef.current
      if (input) input.setSelectionRange(input.value.length, input.value.length)
    })
  }

  function removeSearchHistoryItem(term: string) {
    setSearchHistory((current) => {
      const next = current.filter((item) => item !== term)
      saveSearchHistory(next)
      return next
    })
  }

  function clearSearchHistory() {
    setSearchHistory([])
    saveSearchHistory([])
  }

  function clearSearch() {
    setQuery('')
    setActiveQuery('')
    if (nativeRuntime) {
      void loadBrowse({ tab: browseTab, q: '', cursor: null, stack: [null], index: 0 })
    }
  }

  function selectCategoryFilter(name: string) {
    const nextCategory = name && selectedCategory === name ? '' : name
    setSelectedCategory(nextCategory)
    const nextTab: BrowseTab = activeQuery ? 'latest' : (nextCategory ? 'latest' : browseTab)
    if (nextTab !== browseTab) setBrowseTab(nextTab)
    if (nativeRuntime) {
      void loadBrowse({ tab: nextTab, q: activeQuery, category: nextCategory, cursor: null, stack: [null], index: 0 })
    }
  }

  function selectRatingFilter(value: string) {
    setMinRating(value)
    const nextTab: BrowseTab = activeQuery ? 'latest' : (value !== '0' ? 'latest' : browseTab)
    if (nextTab !== browseTab) setBrowseTab(nextTab)
    if (nativeRuntime) {
      void loadBrowse({ tab: nextTab, q: activeQuery, rating: value, cursor: null, stack: [null], index: 0 })
    }
  }

  function selectFavoriteFolder(value: string) {
    setFavcat(value)
    setActiveQuery('')
    if (nativeRuntime && hasCookie) {
      void loadBrowse({ tab: 'favorites', q: '', fav: value, cursor: null, stack: [null], index: 0 })
    }
  }

  async function openDetail(item: GalleryItem) {
    const token = ++detailRequest.current
    setDetailLoading(true)
    setDetail(null)
    setDetailCover(item.thumbnail)
    setBrowseError('')
    try {
      const data = await engineRequest<GalleryDetail>('gallery', { url: item.galleryUrl, ...connection })
      if (detailRequest.current === token) setDetail(data)
    } catch (error) {
      if (detailRequest.current === token) setBrowseError(errorMessage(error))
    } finally {
      if (detailRequest.current === token) setDetailLoading(false)
    }
  }

  function closeDetail() {
    detailRequest.current += 1
    setDetail(null)
    setDetailCover(undefined)
    setDetailLoading(false)
  }

  function downloadGallery(galleryUrl: string, title: string) {
    const taskId = id()
    void startTask({
      id: taskId, kind: 'download', status: 'running', title: title || '正在识别作品标题', url: galleryUrl,
      progress: 0, success: 0, failed: 0, total: 0, detail: '正在连接…', createdAt: new Date().toISOString(),
    }, 'download', {
      url: galleryUrl, save_path: settings.savePath, folder_name: '',
      proxy_host: effectiveProxyHost, proxy_port: effectiveProxyPort,
      generate_pdf: settings.generatePdf, pdf_author: settings.pdfAuthor,
      site: settings.site, cookie: settings.cookie,
    })
    closeDetail()
    setSection('downloads')
  }

  function scheduleReaderPrefetch(gallery: GalleryDetail, currentIndex: number) {
    if (readerPrefetchTimer.current !== null) {
      window.clearTimeout(readerPrefetchTimer.current)
      readerPrefetchTimer.current = null
    }
    const total = Math.max(1, gallery.pages || 1)
    const nextIndex = currentIndex + 1
    if (nextIndex > total) return
    const key = `${gallery.galleryUrl}|${nextIndex}`
    if (readerPrefetched.current.has(key)) return
    readerPrefetchTimer.current = window.setTimeout(() => {
      readerPrefetchTimer.current = null
      if (readerPrefetched.current.has(key)) return
      if (readerPrefetched.current.size >= 128) {
        const oldest = readerPrefetched.current.values().next().value
        if (oldest) readerPrefetched.current.delete(oldest)
      }
      readerPrefetched.current.add(key)
      const pageUrl = gallery.thumbnails.find((item) => item.index === nextIndex)?.url
      // Warm the engine's on-disk cache for the next page only; image bytes never enter JS.
      void engineRequest('reader_page', {
        gallery_url: gallery.galleryUrl, index: nextIndex, page_url: pageUrl, ...connection,
      }, 25000).catch(() => {
        readerPrefetched.current.delete(key)
      })
    }, 600)
  }

  async function loadReaderPage(gallery: GalleryDetail, index: number) {
    const token = ++readerRequest.current
    if (readerPrefetchTimer.current !== null) {
      window.clearTimeout(readerPrefetchTimer.current)
      readerPrefetchTimer.current = null
    }
    setJumpValue(String(index))
    setReaderHudVisible(true)
    setReader((current) => current ? { ...current, index, loading: true, error: undefined, dataUrl: undefined } : current)
    try {
      const pageUrl = gallery.thumbnails.find((item) => item.index === index)?.url
      const data = await engineRequest<ReaderPageResult>('reader_page', {
        gallery_url: gallery.galleryUrl, index, page_url: pageUrl, ...connection,
      })
      if (readerRequest.current !== token) return
      const src = data.file ? thumbnailUrl(data.file) : (data.dataUrl ?? '')
      if (!src) throw new Error('阅读页图片数据为空。')
      setReader((current) => current ? { ...current, index: data.index, dataUrl: src, loading: false, error: undefined } : current)
      revealReaderHud()
      scheduleReaderPrefetch(gallery, data.index)
    } catch (error) {
      if (readerRequest.current !== token) return
      setReader((current) => current ? { ...current, loading: false, error: errorMessage(error) } : current)
    }
  }

  function openReader(gallery: GalleryDetail, index: number) {
    const total = Math.max(1, gallery.pages || 1)
    const safeIndex = Math.min(Math.max(1, index), total)
    setReader({ gallery, index: safeIndex, loading: true })
    void loadReaderPage(gallery, safeIndex)
  }

  function closeReader() {
    readerRequest.current += 1
    if (hudTimer.current !== null) window.clearTimeout(hudTimer.current)
    if (readerPrefetchTimer.current !== null) {
      window.clearTimeout(readerPrefetchTimer.current)
      readerPrefetchTimer.current = null
    }
    setReader(null)
    setReaderHudVisible(true)
  }

  async function stepReader(delta: number) {
    if (!reader) return
    const total = Math.max(1, reader.gallery.pages || 1)
    const target = reader.index + delta
    if (target < 1 || target > total) return
    await loadReaderPage(reader.gallery, target)
  }

  function submitJump(event: FormEvent) {
    event.preventDefault()
    if (!reader) return
    const parsed = Number.parseInt(jumpValue, 10)
    if (!Number.isFinite(parsed)) return
    const total = Math.max(1, reader.gallery.pages || 1)
    const target = Math.min(Math.max(1, parsed), total)
    if (target !== reader.index) void loadReaderPage(reader.gallery, target)
  }

  const primaryNav = [
    ['browse', Compass, '探索画廊'],
    ['downloads', Download, '下载队列'],
    ['pdf', FileOutput, 'PDF 工具'],
    ['history', Clock3, '历史记录'],
  ] as const

  const sectionTitle: Record<SectionKey, string> = {
    browse: '探索画廊',
    downloads: '下载队列',
    pdf: 'PDF 工具',
    history: '历史记录',
    settings: '偏好设置',
  }

  const themeIcon = themeMode === 'light' ? <Sun size={15} /> : themeMode === 'dark' ? <Moon size={15} /> : <Monitor size={15} />
  const themeLabel = themeMode === 'light' ? '浅色外观' : themeMode === 'dark' ? '深色外观' : '跟随系统'
  const shellClasses = [
    'app-shell',
    shellClassName,
    nativeRuntime ? 'is-tauri' : 'is-preview',
    sidebarCollapsed ? 'sidebar-collapsed' : '',
    showInspector ? 'inspector-open' : 'inspector-closed',
  ].filter(Boolean).join(' ')

  const renderTaskRow = (task: Task, fromHistory = false) => {
    const restored = restoreTaskTitle(task)
    const isSelected = selectedTask?.id === task.id
    return (
      <div
        key={task.id}
        role="button"
        tabIndex={0}
        className={isSelected ? 'task-row selected' : 'task-row'}
        onClick={() => {
          if (fromHistory) setSection('downloads')
          void selectOrOpenTask(task)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            if (fromHistory) setSection('downloads')
            void selectOrOpenTask(task)
          }
        }}
        title={task.outputPath ? '点击打开输出位置' : undefined}
      >
        <TaskStatusIcon status={task.status} />
        <div className="task-main">
          <strong>{restored.title}</strong>
          <span className="task-detail-line">
            <span>{task.detail}</span>
            {task.kind === 'pdf' && <span className="kind-badge">PDF</span>}
          </span>
        </div>
        <div className="task-progress">
          <div className="task-progress-meta">
            <span>{task.total ? `${task.success} / ${task.total} 页` : statusLabel(task)}</span>
            <b>{Math.round(task.progress)}%</b>
          </div>
          <div className="track">
            <i className={task.status} style={{ width: `${task.progress}%` }} />
          </div>
        </div>
        <div className="task-row-actions">
          {task.status === 'running' && nativeRuntime && (
            <button
              type="button"
              className="row-action-btn danger"
              aria-label="停止任务"
              title="停止任务"
              onClick={(event) => { event.stopPropagation(); void cancelTaskById(task.id) }}
            >
              <X size={14} />
            </button>
          )}
          {task.outputPath && (
            <button
              type="button"
              className="row-action-btn"
              aria-label="打开输出位置"
              title="打开输出位置"
              onClick={(event) => { event.stopPropagation(); void openTaskOutput(task.outputPath) }}
            >
              <FolderOpen size={14} />
            </button>
          )}
          <ChevronRight size={15} className="row-chevron" />
        </div>
      </div>
    )
  }

  return <>
    <main className={shellClasses}>
      {/* Floating Liquid Glass Sidebar */}
      <aside className="sidebar" aria-label="主导航">
        <div className="sidebar-drag-top" data-tauri-drag-region>
          <button
            type="button"
            className="glass-icon-btn sidebar-toggle"
            onClick={() => setSidebarCollapsed((value) => !value)}
            aria-label={sidebarCollapsed ? '展开边栏' : '收起边栏'}
            title={sidebarCollapsed ? '展开边栏' : '收起边栏'}
          >
            <PanelLeft size={15} />
          </button>
        </div>

        <Brand subtitle={settings.site === 'ex-hentai' ? 'ExHentai' : 'E-Hentai'} compact={sidebarCollapsed} />

        <nav className="sidebar-nav">
          {primaryNav.map(([key, Icon, label]) => (
            <button
              key={key}
              type="button"
              className={section === key ? 'nav-item active' : 'nav-item'}
              onClick={() => setSection(key)}
              title={sidebarCollapsed ? label : undefined}
              aria-current={section === key ? 'page' : undefined}
            >
              <Icon size={16} strokeWidth={section === key ? 2.2 : 1.9} />
              {!sidebarCollapsed && <span>{label}</span>}
              {key === 'downloads' && activeCount > 0 && (
                <em className={sidebarCollapsed ? 'nav-badge compact' : 'nav-badge'}>{activeCount}</em>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className={section === 'settings' ? 'nav-item active' : 'nav-item'}
            onClick={() => setSection('settings')}
            title={sidebarCollapsed ? '偏好设置' : undefined}
            aria-current={section === 'settings' ? 'page' : undefined}
          >
            <Settings2 size={16} strokeWidth={section === 'settings' ? 2.2 : 1.9} />
            {!sidebarCollapsed && <span>偏好设置</span>}
          </button>

          {!sidebarCollapsed && (
            <button
              type="button"
              className="sidebar-status-card"
              onClick={() => setSection('settings')}
              title={`站点：${settings.site} · ${proxyActive ? `代理 ${effectiveProxyHost}:${effectiveProxyPort}` : '直连'}（点击配置）`}
            >
              <span className={`conn-dot ${hasCookie ? 'ok' : proxyActive ? 'proxy' : 'neutral'}`} />
              <div className="conn-copy">
                <strong>{proxyActive ? '代理连接' : '直连模式'}</strong>
                <span>{hasCookie ? '已登录账号' : '未登录账号'}</span>
              </div>
              <ChevronRight size={13} className="conn-chevron" />
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Stage (scrolls underneath floating glass toolbar) */}
      <section className="workspace">
        {section === 'browse' && browseLoading && results.length > 0 && (
          <div className="workspace-loading-bar" aria-hidden="true"><i /></div>
        )}
        <header className="topbar" data-tauri-drag-region>
          <div className="topbar-leading" data-tauri-drag-region>
            {sidebarCollapsed && (
              <button
                type="button"
                className="glass-pill-btn icon-only"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="展开边栏"
                title="展开边栏"
              >
                <PanelLeft size={16} />
              </button>
            )}
            <h1 data-tauri-drag-region>{sectionTitle[section]}</h1>
          </div>

          <div className="topbar-center">
            {section === 'browse' && (
              <div className="segmented-glass" role="tablist" aria-label="浏览视图">
                <button
                  type="button"
                  role="tab"
                  aria-selected={browseTab === 'popular' && !activeQuery}
                  className={browseTab === 'popular' && !activeQuery ? 'seg-item active' : 'seg-item'}
                  onClick={() => switchTab('popular')}
                >
                  <Flame size={14} />
                  <span>推荐</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={browseTab === 'latest' && !activeQuery}
                  className={browseTab === 'latest' && !activeQuery ? 'seg-item active' : 'seg-item'}
                  onClick={() => switchTab('latest')}
                >
                  <Clock3 size={14} />
                  <span>最新</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={browseTab === 'favorites' && !activeQuery}
                  className={browseTab === 'favorites' && !activeQuery ? 'seg-item active' : 'seg-item'}
                  onClick={() => switchTab('favorites')}
                >
                  <Star size={14} />
                  <span>收藏夹</span>
                </button>
              </div>
            )}

            {section === 'downloads' && tasks.length > 0 && (
              <div className="toolbar-summary-pill">
                <span className={activeCount > 0 ? 'summary-dot live' : 'summary-dot'} />
                <span>{activeCount > 0 ? `${activeCount} 项进行中` : `已完成 ${completedCount} / ${tasks.length}`}</span>
              </div>
            )}
          </div>

          <div className="topbar-actions">
            {section === 'browse' && (
              <button
                type="button"
                className="glass-pill-btn icon-only"
                onClick={() => void loadBrowse({ cursor: cursors[cursorIndex], stack: cursors, index: cursorIndex, force: true })}
                disabled={browseLoading}
                aria-label="刷新当前列表"
                title="刷新"
              >
                <RefreshCw size={14} className={browseLoading ? 'spin' : undefined} />
              </button>
            )}

            {(section === 'downloads' || section === 'history') && (
              <button
                type="button"
                className={inspectorOpen ? 'glass-pill-btn active' : 'glass-pill-btn'}
                onClick={() => setInspectorOpen((open) => !open)}
                aria-label={inspectorOpen ? '隐藏详情面板' : '显示详情面板'}
                title={inspectorOpen ? '隐藏详情面板' : '显示详情面板'}
              >
                <PanelRight size={15} />
                <span className="hide-compact">详情</span>
              </button>
            )}

            <button
              type="button"
              className="glass-pill-btn icon-only"
              onClick={cycleTheme}
              aria-label={`外观：${themeLabel}`}
              title={`外观：${themeLabel}（点击切换）`}
            >
              {themeIcon}
            </button>
          </div>
        </header>

        <div className="workspace-scroll">
          {section === 'browse' && (
            <div className="view-stack browse-view">
              {/* Unified Search Bar (always dedicated to search) */}
              <form className="search-capsule-form" onSubmit={submitSearch}>
                <div className="search-capsule">
                  <Search size={16} className="search-leading-icon" />
                  <input
                    ref={searchInputRef}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索标题或标签，如 language:chinese female:swimsuit"
                    aria-label="搜索关键词"
                  />
                  {(query || activeQuery) && (
                    <button type="button" className="clear-input-btn" onClick={clearSearch} aria-label="清除搜索">
                      <X size={13} />
                    </button>
                  )}
                  <span className="capsule-divider" aria-hidden="true" />
                  <GlassSelect
                    value={minRating}
                    onChange={selectRatingFilter}
                    ariaLabel="最低评分"
                    options={[
                      { value: '0', label: '不限评分' },
                      { value: '2', label: '2 星+' },
                      { value: '3', label: '3 星+' },
                      { value: '4', label: '4 星+' },
                      { value: '5', label: '5 星' },
                    ]}
                  />
                  <button className="primary-pill-button" type="submit" disabled={browseLoading}>
                    {browseLoading ? <LoaderCircle size={15} className="spin" /> : null}
                    <span>搜索</span>
                  </button>
                </div>
              </form>

              <div className="search-history-row">
                <span className="search-history-label" title="最近搜索标签：点击填充到搜索框，可继续组合修改后搜索">
                  <Clock3 size={12} />历史
                </span>
                {searchHistory.length === 0 ? (
                  <span className="search-history-empty">暂无历史，搜索后自动记录；点击标签填入</span>
                ) : (
                  <>
                    <div className="search-history-list" role="group" aria-label="搜索历史标签">
                      {searchHistory.map((item) => (
                        <div key={item} className={`search-history-chip${query.trim() === item ? ' is-filled' : ''}`}>
                          <button
                            type="button"
                            className="search-history-fill"
                            onClick={() => fillSearchFromHistory(item)}
                            title={`填充到搜索框：${item}`}
                          >
                            {item}
                          </button>
                          <button
                            type="button"
                            className="search-history-remove"
                            onClick={() => removeSearchHistoryItem(item)}
                            aria-label={`删除历史标签 ${item}`}
                            title="删除这条历史"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <button type="button" className="search-history-clear" onClick={clearSearchHistory} title="清空全部搜索历史">清空</button>
                  </>
                )}
              </div>

              {/* Inline Category / Favorite Folder Filter Strip */}
              {(browseTab !== 'favorites' || activeQuery) ? (
                <div className="filter-strip" role="group" aria-label="分类筛选">
                  <button
                    type="button"
                    className={!selectedCategory ? 'filter-pill active' : 'filter-pill'}
                    onClick={() => selectCategoryFilter('')}
                  >
                    全部
                  </button>
                  {CATEGORY_NAMES.map((name) => (
                    <button
                      type="button"
                      key={name}
                      className={selectedCategory === name ? 'filter-pill active' : 'filter-pill'}
                      onClick={() => selectCategoryFilter(name)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="filter-strip" role="group" aria-label="收藏夹分类">
                  {Array.from({ length: 10 }, (_, index) => (
                    <button
                      type="button"
                      key={index}
                      className={favcat === String(index) ? 'filter-pill active' : 'filter-pill'}
                      onClick={() => selectFavoriteFolder(String(index))}
                    >
                      收藏夹 {index}
                    </button>
                  ))}
                </div>
              )}

              {browseTab === 'favorites' && !activeQuery && !hasCookie && (
                <div className="inline-banner">
                  <AlertCircle size={15} />
                  <span>登录 E-Hentai 账号后即可查看收藏夹。</span>
                  <button type="button" className="text-link-btn" onClick={() => void startLogin()}>登录账号</button>
                </div>
              )}

              {/* Feed Section Header + Pagination */}
              <div className="feed-header">
                <div className="feed-heading">
                  <h2>
                    {activeQuery
                      ? `搜索：${activeQuery}`
                      : browseTab === 'popular'
                        ? '热门推荐'
                        : browseTab === 'favorites'
                          ? `收藏夹 ${favcat}`
                          : (selectedCategory || '最新画廊')}
                  </h2>
                  {activeQuery && (
                    <button type="button" className="glass-pill-btn compact" onClick={clearSearch}>
                      <X size={12} />清除搜索
                    </button>
                  )}
                  <span className="status-text">
                    {browseLoading
                      ? '加载中…'
                      : totalText || (results.length ? `${results.length} 个结果${cursorIndex > 0 ? ` · 第 ${cursorIndex + 1} 页` : ''}` : '')}
                  </span>
                </div>
                {results.length > 0 && (browseTab !== 'popular' || activeQuery) && (
                  <div className="pager">
                    <button
                      type="button"
                      className="glass-pill-btn compact"
                      disabled={cursorIndex === 0 || browseLoading}
                      onClick={() => { const index = cursorIndex - 1; void loadBrowse({ cursor: cursors[index], stack: cursors, index }) }}
                    >
                      <ChevronLeft size={14} />上一页
                    </button>
                    <button
                      type="button"
                      className="glass-pill-btn compact"
                      disabled={!nextCursor || browseLoading}
                      onClick={() => { const stack = cursors.slice(0, cursorIndex + 1).concat(nextCursor); const index = cursorIndex + 1; void loadBrowse({ cursor: nextCursor, stack, index }) }}
                    >
                      下一页<ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </div>

              {browseError && (
                <div className="browse-error-card" role="alert">
                  <div className="error-card-copy">
                    <AlertCircle size={16} />
                    <span>{browseError}</span>
                  </div>
                  <div className="error-card-actions">
                    {/登录|Cookie|igneous/i.test(browseError) && (
                      <button type="button" className="primary-pill-button compact" onClick={() => void startLogin()}>
                        <LogIn size={13} />登录账号
                      </button>
                    )}
                    <button type="button" className="glass-pill-btn compact" onClick={() => setSection('settings')}>
                      检查代理设置
                    </button>
                    <button type="button" className="primary-pill-button compact" onClick={() => void loadBrowse({ cursor: cursors[cursorIndex], stack: cursors, index: cursorIndex, force: true })}>
                      <RefreshCw size={13} />重试
                    </button>
                  </div>
                </div>
              )}

              {browseLoading && results.length === 0 && (
                <div className="gallery-grid" aria-hidden="true">
                  {Array.from({ length: 12 }, (_, idx) => (
                    <div key={idx} className="gallery-card skeleton" style={{ animationDelay: `${Math.min(idx, 10) * 32}ms` }}>
                      <div className="gallery-thumb shimmer">
                        <span className="skeleton-pill top-left" />
                        <span className="skeleton-pill bottom-right" />
                      </div>
                      <div className="gallery-body">
                        <div className="skeleton-line shimmer" />
                        <div className="skeleton-line medium shimmer" />
                        <div className="skeleton-meta-row">
                          <span className="skeleton-line short shimmer" />
                          <span className="skeleton-line date shimmer" />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {!browseLoading && results.length === 0 && !browseError && (
                <div className="empty-state compact-empty">
                  <div className="empty-icon-badge">
                    {browseTab === 'popular' ? <Flame size={26} /> : browseTab === 'favorites' ? <Star size={26} /> : <Compass size={26} />}
                  </div>
                  <h2>
                    {activeQuery
                      ? '没有找到匹配的作品'
                      : browseTab === 'favorites'
                        ? (hasCookie ? '这个收藏夹暂无作品' : '尚未登录账号')
                        : browseInitialized
                          ? '暂无内容'
                          : '点击加载首页推荐'}
                  </h2>
                  <p>
                    {activeQuery
                      ? '试试减少关键词或切换上方分类筛选。'
                      : browseTab === 'favorites' && !hasCookie
                        ? '登录 E-Hentai 账号后即可读取收藏夹。'
                        : '浏览热门画廊推荐、按分类筛选，或在上方搜索框输入关键词。'}
                  </p>
                  <button
                    type="button"
                    className="primary-pill-button"
                    onClick={() => browseTab === 'favorites' && !hasCookie
                      ? void startLogin()
                      : void loadBrowse({ cursor: null, stack: [null], index: 0 })}
                  >
                    {browseTab === 'favorites' && !hasCookie ? <LogIn size={15} /> : <RefreshCw size={15} />}
                    <span>{browseTab === 'favorites' && !hasCookie ? '登录账号' : '加载内容'}</span>
                  </button>
                </div>
              )}

              {results.length > 0 && (
                <div className={browseLoading ? 'gallery-grid is-refreshing' : 'gallery-grid'}>
                  {results.map((item, idx) => (
                    <article
                      className="gallery-card"
                      key={item.galleryUrl}
                      style={{ animationDelay: `${Math.min(idx, 11) * 26}ms` }}
                      tabIndex={0}
                      onClick={() => void openDetail(item)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          void openDetail(item)
                        }
                      }}
                    >
                      <div className="gallery-thumb">
                        <CoverImage
                          src={item.thumbnail}
                          alt={item.title}
                          useProxy={proxyActive && nativeRuntime}
                          connection={connection}
                        />
                        <span className="poster-badge top-left">{item.category || 'Gallery'}</span>
                        {typeof item.rating === 'number' ? (
                          <span className="poster-badge top-right rating-badge" title={`平均评分 ${item.rating} 星（列表按 0.5 星步进显示，点击查看精确均分）`}>
                            <Star size={10} className="rating-star-icon" />
                            {item.rating % 1 === 0 ? item.rating.toFixed(0) : item.rating.toFixed(1)}
                          </span>
                        ) : item.rating === null ? (
                          <span className="poster-badge top-right rating-badge unrated" title="暂无评分">未评分</span>
                        ) : null}
                        {item.pages > 0 && <span className="poster-badge bottom-right">{item.pages} 页</span>}
                        <div className="poster-hover-actions">
                          <button
                            type="button"
                            className="poster-action-btn"
                            onClick={(event) => { event.stopPropagation(); void openDetail(item) }}
                          >
                            <BookOpen size={13} />详情
                          </button>
                          <button
                            type="button"
                            className="poster-action-btn primary"
                            onClick={(event) => { event.stopPropagation(); downloadGallery(item.galleryUrl, item.title) }}
                          >
                            <Download size={13} />下载
                          </button>
                        </div>
                      </div>
                      <div className="gallery-body">
                        <h3 title={item.title}>{item.title}</h3>
                        <p className="gallery-sub">
                          <span>{item.uploader || '未知上传者'}</span>
                          {item.posted && <span>{item.posted.slice(0, 10)}</span>}
                        </p>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {section === 'downloads' && (
            <div className="view-stack">
              <form className="composer-card" onSubmit={submitDownload}>
                <div className="composer-row">
                  <div className="input-shell url-shell">
                    <Globe size={15} className="input-icon" />
                    <input
                      id="url"
                      value={url}
                      onChange={(event) => setUrl(event.target.value)}
                      placeholder="粘贴画廊或第一页链接：https://e-hentai.org/g/… 或 /s/…"
                      autoComplete="off"
                      aria-label="作品地址"
                      required
                    />
                  </div>
                  <button className="primary-pill-button" type="submit">
                    <Plus size={16} />
                    <span>添加下载</span>
                  </button>
                </div>
                <div className="composer-meta">
                  <div className="input-shell compact-shell">
                    <FolderOpen size={14} className="input-icon" />
                    <input
                      id="name"
                      value={folderName}
                      onChange={(event) => setFolderName(event.target.value)}
                      placeholder="可选：自定义文件夹名称"
                      aria-label="自定义文件夹名称"
                    />
                  </div>
                  <label className="mac-switch-label">
                    <span>完成后生成 PDF</span>
                    <input
                      type="checkbox"
                      className="mac-switch"
                      checked={settings.generatePdf}
                      onChange={(event) => setSettings({ ...settings, generatePdf: event.target.checked })}
                    />
                  </label>
                </div>
              </form>

              {tasks.length > 0 && (
                <div className="list-toolbar">
                  <div className="segmented-glass subtle" role="tablist" aria-label="任务筛选">
                    {([
                      ['all', `全部 ${tasks.length}`],
                      ['running', `进行中 ${activeCount}`],
                      ['completed', `已完成 ${completedCount}`],
                      ['failed', `异常 ${failedCount}`],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        role="tab"
                        aria-selected={taskFilter === key}
                        className={taskFilter === key ? 'seg-item active' : 'seg-item'}
                        onClick={() => setTaskFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {tasks.length === 0 ? (
                <div className="empty-state compact-empty">
                  <div className="empty-icon-badge"><Download size={26} /></div>
                  <h2>队列为空</h2>
                  <p>在上方粘贴作品链接创建任务，或前往「探索画廊」一键下载。</p>
                  <button type="button" className="glass-pill-btn" onClick={() => setSection('browse')}>
                    <Compass size={15} />
                    <span>前往探索画廊</span>
                  </button>
                </div>
              ) : filteredTasks.length === 0 ? (
                <div className="empty-state compact-empty">
                  <p>当前筛选条件下没有任务。</p>
                  <button type="button" className="glass-pill-btn" onClick={() => setTaskFilter('all')}>显示全部任务</button>
                </div>
              ) : (
                <section className="grouped-list" aria-label="下载任务">
                  {filteredTasks.map((task) => renderTaskRow(task))}
                </section>
              )}
            </div>
          )}

          {section === 'pdf' && (
            <div className="view-stack centered-sheet">
              <form className="utility-sheet" onSubmit={submitPdf}>
                <div className="sheet-hero">
                  <span className="sheet-hero-icon"><FileOutput size={24} /></span>
                  <div>
                    <h2>从图片文件夹生成 PDF</h2>
                    <p>按自然文件名顺序合并 JPG、PNG、WebP 图片为便携文档。</p>
                  </div>
                </div>

                <div className="grouped-settings-card">
                  <label className="setting-row stacked">
                    <div className="setting-row-copy">
                      <strong>图片文件夹路径</strong>
                      <span>选择或粘贴包含漫画图片的本地目录</span>
                    </div>
                    <input
                      value={pdfFolder}
                      onChange={(event) => setPdfFolder(event.target.value)}
                      placeholder={platform === 'mac' ? '/Users/name/Downloads/作品名称' : 'D:\\Manga\\作品名称'}
                      required
                    />
                  </label>
                  <label className="setting-row stacked">
                    <div className="setting-row-copy">
                      <strong>输出文件名</strong>
                      <span>留空时自动沿用图片文件夹名称</span>
                    </div>
                    <input
                      value={pdfName}
                      onChange={(event) => setPdfName(event.target.value)}
                      placeholder="例如：第一卷.pdf"
                    />
                  </label>
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <strong>PDF 作者元数据</strong>
                      <span>{settings.pdfAuthor ? `将写入：${settings.pdfAuthor}` : '未设置（可在偏好设置中配置）'}</span>
                    </div>
                    <button type="button" className="glass-pill-btn compact" onClick={() => setSection('settings')}>配置</button>
                  </div>
                </div>

                <div className="utility-actions">
                  <button className="primary-pill-button" type="submit">
                    <FileOutput size={16} />
                    <span>开始生成 PDF</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {section === 'history' && (
            <div className="view-stack">
              {tasks.length > 0 && (
                <div className="history-search-row">
                  <div className="input-shell">
                    <Search size={15} className="input-icon" />
                    <input
                      value={historyQuery}
                      onChange={(event) => setHistoryQuery(event.target.value)}
                      placeholder="筛选历史任务标题、状态或输出路径…"
                      aria-label="筛选历史任务"
                    />
                    {historyQuery && (
                      <button type="button" className="clear-input-btn" onClick={() => setHistoryQuery('')} aria-label="清空筛选">
                        <X size={13} />
                      </button>
                    )}
                  </div>
                  <span className="status-text">{historyTasks.length} / {tasks.length} 项</span>
                </div>
              )}

              {tasks.length === 0 ? (
                <div className="empty-state compact-empty">
                  <div className="empty-icon-badge"><Clock3 size={26} /></div>
                  <h2>暂无历史记录</h2>
                  <p>下载或生成的 PDF 任务会自动保存在本机，重启后仍可查看。</p>
                </div>
              ) : historyTasks.length === 0 ? (
                <div className="empty-state compact-empty">
                  <p>没有匹配“{historyQuery}”的任务记录。</p>
                  <button type="button" className="glass-pill-btn" onClick={() => setHistoryQuery('')}>清空筛选</button>
                </div>
              ) : (
                <section className="grouped-list" aria-label="已保存任务">
                  {historyTasks.map((task) => renderTaskRow(task, true))}
                </section>
              )}
            </div>
          )}

          {section === 'settings' && (
            <div className="view-stack centered-sheet">
              <div className="settings-section">
                <h3 className="settings-group-title"><Sun size={14} />外观与显示</h3>
                <div className="grouped-settings-card">
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <strong>主题外观</strong>
                      <span>支持 macOS 浅色与深色液态玻璃材质</span>
                    </div>
                    <div className="segmented-glass subtle">
                      {([
                        ['system', Monitor, '跟随系统'],
                        ['light', Sun, '浅色'],
                        ['dark', Moon, '深色'],
                      ] as const).map(([mode, Icon, label]) => (
                        <button
                          key={mode}
                          type="button"
                          className={themeMode === mode ? 'seg-item active' : 'seg-item'}
                          onClick={() => setThemeMode(mode)}
                        >
                          <Icon size={13} />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="settings-section">
                <h3 className="settings-group-title"><HardDrive size={14} />存储与输出</h3>
                <div className="grouped-settings-card">
                  <label className="setting-row stacked">
                    <div className="setting-row-copy">
                      <strong>默认保存位置</strong>
                      <span>下载后的图片与 PDF 将保存至此目录</span>
                    </div>
                    <input
                      value={settings.savePath}
                      placeholder={platform === 'mac' ? '默认使用系统「下载」目录' : 'D:\\'}
                      onChange={(event) => setSettings({ ...settings, savePath: event.target.value })}
                    />
                  </label>
                  <label className="setting-row">
                    <div className="setting-row-copy">
                      <strong>下载完成后自动生成 PDF</strong>
                      <span>创建下载任务时的默认选项</span>
                    </div>
                    <input
                      type="checkbox"
                      className="mac-switch"
                      checked={settings.generatePdf}
                      onChange={(event) => setSettings({ ...settings, generatePdf: event.target.checked })}
                    />
                  </label>
                  <label className="setting-row">
                    <div className="setting-row-copy">
                      <strong>PDF 作者（可选）</strong>
                      <span>写入生成 PDF 文件的作者属性</span>
                    </div>
                    <input
                      className="row-input"
                      value={settings.pdfAuthor}
                      placeholder="未设置"
                      onChange={(event) => setSettings({ ...settings, pdfAuthor: event.target.value })}
                    />
                  </label>
                </div>
              </div>

              <div className="settings-section">
                <h3 className="settings-group-title"><Network size={14} />网络与代理</h3>
                <div className="grouped-settings-card">
                  <label className="setting-row">
                    <div className="setting-row-copy">
                      <strong>启用代理</strong>
                      <span>
                        {proxyActive
                          ? `当前通过 ${settings.proxyHost.trim()}:${settings.proxyPort || '—'} 连接`
                          : settings.proxyEnabled
                            ? '请填写代理主机地址，或关闭开关使用直连'
                            : '已关闭代理，当前直接连接目标站点（地址已保留）'}
                      </span>
                    </div>
                    <div className="setting-row-control">
                      <span className={`status-chip ${proxyActive ? 'active' : ''}`}>
                        {proxyActive ? '已开启' : '直连'}
                      </span>
                      <input
                        type="checkbox"
                        className="mac-switch"
                        checked={settings.proxyEnabled}
                        onChange={(event) => setSettings({ ...settings, proxyEnabled: event.target.checked })}
                      />
                    </div>
                  </label>
                  <div className={`setting-row two-col-row ${settings.proxyEnabled ? '' : 'disabled-row'}`}>
                    <label>
                      <span>代理主机</span>
                      <input
                        value={settings.proxyHost}
                        disabled={!settings.proxyEnabled}
                        placeholder="127.0.0.1"
                        onChange={(event) => setSettings({ ...settings, proxyHost: event.target.value })}
                      />
                    </label>
                    <label>
                      <span>代理端口</span>
                      <input
                        value={settings.proxyPort}
                        disabled={!settings.proxyEnabled}
                        placeholder="7890"
                        onChange={(event) => setSettings({ ...settings, proxyPort: event.target.value })}
                      />
                    </label>
                  </div>
                </div>
              </div>

              <div className="settings-section">
                <h3 className="settings-group-title"><Globe size={14} />站点与账号</h3>
                <div className="grouped-settings-card">
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <strong>目标站点</strong>
                      <span>切换浏览与下载所使用的站点域名</span>
                    </div>
                    <div className="segmented-glass subtle">
                      {(['e-hentai', 'ex-hentai'] as SiteId[]).map((site) => (
                        <button
                          key={site}
                          type="button"
                          className={settings.site === site ? 'seg-item active' : 'seg-item'}
                          onClick={() => setSettings({ ...settings, site })}
                        >
                          {site}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="setting-row">
                    <div className="setting-row-copy">
                      <strong>账号</strong>
                      <span>{hasCookie ? '已登录，可访问 ex-hentai 与收藏夹' : '登录 E-Hentai 账号后可使用 ex-hentai 与收藏夹'}</span>
                    </div>
                    <div className="setting-row-control">
                      <span className={`status-chip ${hasCookie ? 'active' : ''}`}>{hasCookie ? '已登录' : '未登录'}</span>
                      {hasCookie ? (
                        <button type="button" className="glass-pill-btn compact" onClick={() => void logout()}>
                          <LogOut size={13} />退出登录
                        </button>
                      ) : (
                        <button type="button" className="primary-pill-button compact" onClick={() => void startLogin()} disabled={loginPending}>
                          {loginPending ? <LoaderCircle size={13} className="spin" /> : <LogIn size={13} />}
                          <span>登录账号</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                {loginError && (
                  <div className="inline-banner login-error-banner" role="alert">
                    <AlertCircle size={15} />
                    <span>{loginError}</span>
                  </div>
                )}
                <p className="setting-note"><AlertCircle size={14} />登录在应用内窗口中完成，密码不会保存；仅登录凭证保存在本机。</p>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Contextual Floating Liquid Glass Inspector (Downloads & History only) */}
      {showInspector && (
        <aside className="inspector" aria-label="任务详情">
          <div className="inspector-head">
            <span>检查器</span>
            <div className="inspector-head-actions">
              {selectedTask?.status === 'running' && (
                <button type="button" className="danger-pill-btn" onClick={() => void cancelTaskById(selectedTask.id)}>
                  <X size={13} />停止
                </button>
              )}
              <button
                type="button"
                className="glass-icon-btn"
                onClick={() => setInspectorOpen(false)}
                aria-label="收起详情面板"
                title="收起详情面板"
              >
                <X size={14} />
              </button>
            </div>
          </div>

          {selectedTask ? (
            <div className="inspector-body">
              <SvgProgressRing value={selectedTask.progress} status={selectedTask.status} />
              <div className="inspect-copy">
                <span className={`pill ${selectedTask.status}`}>
                  {selectedTask.status === 'completed' ? <Check size={12} /> : selectedTask.status === 'failed' ? <AlertCircle size={12} /> : selectedTask.status === 'running' ? <LoaderCircle size={12} className="spin" /> : <X size={12} />}
                  {statusLabel(selectedTask)}
                </span>
                <h2>{restoreTaskTitle(selectedTask).title}</h2>
                <p>{selectedTask.detail}</p>
              </div>
              <dl className="inspect-stats">
                <div><dt>成功</dt><dd>{selectedTask.success}</dd></div>
                <div><dt>失败</dt><dd className={selectedTask.failed ? 'danger' : ''}>{selectedTask.failed}</dd></div>
                <div><dt>总页数</dt><dd>{selectedTask.total || '—'}</dd></div>
              </dl>
              {selectedTask.outputPath && (
                <button
                  type="button"
                  className="path-button"
                  onClick={() => void openTaskOutput(selectedTask.outputPath)}
                  title={selectedTask.outputPath}
                >
                  <FolderOpen size={15} />
                  <span>{selectedTask.outputPath}</span>
                </button>
              )}
            </div>
          ) : (
            <div className="inspector-empty">
              <Download size={22} />
              <p>选择任意任务即可查看下载进度与详情。</p>
            </div>
          )}

          <div className="log-panel">
            <div className="log-panel-head">
              <span>活动日志</span>
              <button type="button" onClick={() => void copyLogs()} aria-label="复制日志" title="复制日志">
                {copiedLogs ? <Check size={13} /> : <Copy size={13} />}
              </button>
            </div>
            <pre>{logs.length ? logs.slice(-12).join('\n') : '暂无活动日志'}</pre>
          </div>
        </aside>
      )}
    </main>

    {loginPending && (
      <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="账号登录">
        <div className="modal login-modal">
          <div className="login-modal-icon">
            {loginBusy ? <LoaderCircle size={26} className="spin" /> : <LogIn size={26} />}
          </div>
          <h2>{loginBusy ? '正在同步登录状态…' : '请在登录窗口中完成登录'}</h2>
          <p>
            {loginBusy
              ? '正在校验账号并刷新站点凭证，请稍候。'
              : '在打开的登录窗口中输入 E-Hentai 账号和密码；如出现人机验证，请按页面提示完成。登录成功后窗口会自动关闭。'}
          </p>
          <button type="button" className="glass-pill-btn" onClick={() => void cancelLogin()} disabled={loginBusy}>
            取消登录
          </button>
        </div>
      </div>
    )}

    {/* Cinematic Liquid Glass Gallery Detail Sheet */}
    {(detail || detailLoading) && (
      <div className="modal-overlay" onClick={closeDetail} role="dialog" aria-modal="true" aria-label="画廊详情">
        <div className="modal detail-modal" onClick={(event) => event.stopPropagation()}>
          {(detailCover || detail?.thumbnails[0]?.thumb?.sprite) && (
            <div
              className="modal-ambient-bg"
              style={{ backgroundImage: `url(${detailCover || detail?.thumbnails[0]?.thumb?.sprite})` }}
              aria-hidden="true"
            />
          )}

          <header className="modal-head">
            <span className="modal-eyebrow">{detail?.category || '画廊详情'}</span>
            <button type="button" className="glass-icon-btn modal-close" aria-label="关闭详情" onClick={closeDetail}>
              <X size={16} />
            </button>
          </header>

          {detailLoading && (
            <div className="modal-scroll-content detail-skeleton" aria-busy="true" aria-label="正在加载画廊详情">
              <div className="detail-hero">
                <div className="detail-poster">
                  {detailCover ? (
                    <CoverImage
                      src={detailCover}
                      alt="画廊封面"
                      useProxy={proxyActive && nativeRuntime}
                      connection={connection}
                    />
                  ) : (
                    <div className="thumb-loading shimmer" />
                  )}
                </div>
                <div className="detail-hero-copy">
                  <div className="skeleton-line title shimmer" />
                  <div className="skeleton-line title-short shimmer" />
                  <div className="detail-meta">
                    <span className="skeleton-chip shimmer" />
                    <span className="skeleton-chip narrow shimmer" />
                    <span className="skeleton-chip shimmer" />
                    <span className="skeleton-chip narrow shimmer" />
                  </div>
                  <div className="detail-actions">
                    <span className="skeleton-btn primary shimmer" />
                    <span className="skeleton-btn shimmer" />
                  </div>
                </div>
              </div>
              <div className="detail-section">
                <div className="skeleton-line short shimmer" />
                <div className="tag-list">
                  {Array.from({ length: 8 }, (_, idx) => (
                    <span key={idx} className="skeleton-chip wide shimmer" />
                  ))}
                </div>
              </div>
              <div className="detail-section">
                <div className="skeleton-line short shimmer" />
                <div className="detail-thumbs">
                  {Array.from({ length: 10 }, (_, idx) => (
                    <div key={idx} className="page-thumb-skeleton shimmer" />
                  ))}
                </div>
              </div>
            </div>
          )}

          {detail && (
            <div className="modal-scroll-content">
              <div className="detail-hero">
                {detailCover && (
                  <div className="detail-poster">
                    <CoverImage
                      src={detailCover}
                      alt={detail.title}
                      useProxy={proxyActive && nativeRuntime}
                      connection={connection}
                    />
                  </div>
                )}
                <div className="detail-hero-copy">
                  <h2>{detail.title}</h2>
                  <div className="detail-meta">
                    <span className="cat-tag">{detail.category || 'Gallery'}</span>
                    <span>{detail.pages} 页</span>
                    {typeof detail.rating === 'number' && (
                      <span className="rating-pill"><Star size={12} fill="currentColor" />{detail.rating.toFixed(2)}{detail.ratingCount ? ` (${detail.ratingCount})` : ''}</span>
                    )}
                    {detail.language && <span>{detail.language}</span>}
                    {detail.fileSize && <span>{detail.fileSize}</span>}
                    {detail.favorited && <span>收藏 {detail.favorited}</span>}
                  </div>
                  {(detail.uploader || detail.posted) && (
                    <p className="detail-byline">
                      {detail.uploader && <span>上传者：{detail.uploader}</span>}
                      {detail.posted && <span>{detail.posted}</span>}
                    </p>
                  )}
                  <div className="detail-actions">
                    <button type="button" className="primary-pill-button" onClick={() => downloadGallery(detail.galleryUrl, detail.title)}>
                      <Download size={15} />
                      <span>下载全部</span>
                    </button>
                    <button type="button" className="glass-pill-btn" onClick={() => openReader(detail, 1)}>
                      <BookOpen size={15} />
                      <span>开始阅读</span>
                    </button>
                  </div>
                </div>
              </div>

              {detail.tags.length > 0 && (
                <div className="detail-section">
                  <div className="detail-section-head"><span>标签</span><span>{detail.tags.length}</span></div>
                  <div className="tag-list">
                    {detail.tags.map((tag) => (
                      <span className="tag-chip" key={`${tag.namespace}:${tag.tag}`}>
                        {tag.namespace && <em>{tag.namespace}</em>}
                        <span>{tag.tag}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="detail-section">
                <div className="detail-section-head">
                  <span>页面预览</span>
                  <span>前 {detail.thumbnails.length} / {detail.pages} 页</span>
                </div>
                <div className="detail-thumbs">
                  {detail.thumbnails.map((thumb) => (
                    <button
                      type="button"
                      key={thumb.index}
                      className="page-thumb-button"
                      onClick={() => openReader(detail, thumb.index)}
                      title={`阅读第 ${thumb.index} 页`}
                    >
                      {thumb.thumb?.sprite
                        ? <span className="page-thumb" style={{ width: thumb.thumb.width || 120, height: thumb.thumb.height || 160, backgroundImage: `url(${thumb.thumb.sprite})`, backgroundPosition: `-${thumb.thumb.x || 0}px -${thumb.thumb.y || 0}px` }} />
                        : <span className="page-thumb placeholder" />}
                      <span className="page-num-pill">{thumb.index}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    )}

    {/* Immersive Full-Window Reader with Floating Liquid Glass HUD */}
    {reader && (
      <div
        className={`modal-overlay reader-overlay ${platform === 'mac' ? 'is-mac' : ''} ${readerHudVisible || reader.loading || reader.error ? 'hud-visible' : 'hud-hidden'}`}
        onMouseMove={revealReaderHud}
        role="dialog"
        aria-modal="true"
        aria-label="漫画阅读器"
      >
        <div className="reader-modal">
          <header className="reader-hud-top">
            <div className="reader-pill-group title-group">
              <button type="button" className="reader-icon-btn" aria-label="关闭阅读器" onClick={closeReader}>
                <X size={16} />
              </button>
              <strong title={reader.gallery.title}>{reader.gallery.title}</strong>
            </div>
            <div className="reader-pill-group">
              <button
                type="button"
                className="reader-action-btn"
                onClick={() => setReaderFit((fit) => fit === 'contain' ? 'width' : 'contain')}
                title={readerFit === 'contain' ? '切换为适应宽度' : '切换为完整适应'}
              >
                {readerFit === 'contain' ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
                <span>{readerFit === 'contain' ? '适应宽度' : '完整适应'}</span>
              </button>
            </div>
          </header>

          <div
            className={`reader-stage fit-${readerFit}`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              const relX = (event.clientX - rect.left) / rect.width
              if (relX < 0.28) void stepReader(-1)
              else if (relX > 0.72) void stepReader(1)
              else revealReaderHud()
            }}
          >
            {reader.loading && (
              <div className="reader-skeleton-frame shimmer-dark" aria-busy="true" aria-label={`正在加载第 ${reader.index} 页`}>
                <span className="reader-skeleton-badge">第 {reader.index} 页</span>
              </div>
            )}
            {!reader.loading && reader.error && (
              <div className="reader-status error" onClick={(event) => event.stopPropagation()}>
                <AlertCircle size={22} />
                <span>{reader.error}</span>
                <button type="button" className="reader-action-btn" onClick={() => void loadReaderPage(reader.gallery, reader.index)}>重试</button>
              </div>
            )}
            {!reader.loading && !reader.error && reader.dataUrl && (
              <img className="reader-page-img" src={reader.dataUrl} alt={`第 ${reader.index} 页`} />
            )}
          </div>

          <footer className="reader-hud-bottom">
            <div className="reader-nav-capsule" onClick={(event) => event.stopPropagation()}>
              <button
                type="button"
                className="reader-icon-btn"
                disabled={reader.index <= 1 || reader.loading}
                onClick={() => void stepReader(-1)}
                aria-label="上一页"
              >
                <ChevronLeft size={16} />
              </button>
              <form className="jump-form" onSubmit={submitJump}>
                <input
                  value={jumpValue}
                  onChange={(event) => setJumpValue(event.target.value.replace(/[^\d]/g, ''))}
                  onFocus={() => {
                    if (hudTimer.current !== null) window.clearTimeout(hudTimer.current)
                    setReaderHudVisible(true)
                  }}
                  aria-label="跳转到页码"
                />
                <span>/ {Math.max(1, reader.gallery.pages)}</span>
              </form>
              <button
                type="button"
                className="reader-icon-btn"
                disabled={reader.index >= Math.max(1, reader.gallery.pages) || reader.loading}
                onClick={() => void stepReader(1)}
                aria-label="下一页"
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <span className="reader-hint">← → 翻页 · 点击两侧翻页 · Esc 退出</span>
          </footer>
        </div>
      </div>
    )}
  </>
}
