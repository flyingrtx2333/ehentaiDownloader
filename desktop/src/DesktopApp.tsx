import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, BookOpen, Check, ChevronLeft, ChevronRight, Clock3, Copy,
  Download, FileOutput, FolderOpen, LoaderCircle, Plus, Search,
  Settings2, SlidersHorizontal, Star, X,
} from 'lucide-react'
import type {
  AppSettings, BridgeEvent, GalleryDetail, GalleryItem, GalleryListResult,
  ReaderPageResult, SiteId, Task,
} from './types'
import { restoreTaskTitle } from './taskTitle'
import { engineRequest, isTauri } from './engine'
import Brand from './Brand'

type DesktopAppProps = {
  defaultSavePath: string
  shellClassName?: string
  useSystemDownloadDir?: boolean
}

type SessionSnapshot = { tasks?: Task[]; logs?: string[] }
type SectionKey = 'browse' | 'downloads' | 'pdf' | 'history' | 'settings'
type BrowseTab = 'search' | 'favorites'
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

function ProgressRing({ value }: { value: number }) {
  return <div className="progress-ring" style={{ '--progress': `${value * 3.6}deg` } as React.CSSProperties}><span>{Math.round(value)}%</span></div>
}

function isWindowsPath(path: string) {
  return /^[A-Za-z]:\\/.test(path)
}

export default function DesktopApp({ defaultSavePath, shellClassName, useSystemDownloadDir = false }: DesktopAppProps) {
  const defaultSettings: AppSettings = {
    savePath: defaultSavePath, proxyHost: '127.0.0.1', proxyPort: '7890', generatePdf: true, pdfAuthor: '',
    site: 'e-hentai', cookie: '',
  }
  const [section, setSection] = useState<SectionKey>('browse')
  const [settings, setSettings] = useState<AppSettings>(() => {
    const saved = localStorage.getItem('manga-desk.settings')
    return saved ? { ...defaultSettings, ...JSON.parse(saved) } : defaultSettings
  })
  const [url, setUrl] = useState('')
  const [folderName, setFolderName] = useState('')
  const [pdfFolder, setPdfFolder] = useState('')
  const [pdfName, setPdfName] = useState('')
  const [tasks, setTasks] = useState<Task[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [logs, setLogs] = useState<string[]>([])
  const [sessionReady, setSessionReady] = useState(!isTauri())

  const [browseTab, setBrowseTab] = useState<BrowseTab>('search')
  const [query, setQuery] = useState('')
  const [categories, setCategories] = useState<string[]>(CATEGORY_NAMES)
  const [minRating, setMinRating] = useState('0')
  const [favcat, setFavcat] = useState('0')
  const [results, setResults] = useState<GalleryItem[]>([])
  const [totalText, setTotalText] = useState('')
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const [cursorIndex, setCursorIndex] = useState(0)
  const [browseLoading, setBrowseLoading] = useState(false)
  const [browseError, setBrowseError] = useState('')

  const [detail, setDetail] = useState<GalleryDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [reader, setReader] = useState<ReaderState | null>(null)
  const [jumpValue, setJumpValue] = useState('1')

  const browseRequest = useRef(0)
  const detailRequest = useRef(0)
  const readerRequest = useRef(0)

  const selectedTask = useMemo(() => tasks.find((task) => task.id === selectedId) ?? tasks[0], [tasks, selectedId])
  const activeCount = tasks.filter((task) => task.status === 'running').length
  const connection = {
    site: settings.site, cookie: settings.cookie,
    proxy_host: settings.proxyHost, proxy_port: settings.proxyPort,
  }

  useEffect(() => localStorage.setItem('manga-desk.settings', JSON.stringify(settings)), [settings])

  useEffect(() => {
    if (!useSystemDownloadDir || !isTauri() || (settings.savePath && !isWindowsPath(settings.savePath))) return
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<string>('default_download_dir'))
      .then((path) => setSettings((current) => current.savePath && !isWindowsPath(current.savePath) ? current : { ...current, savePath: path }))
      .catch((error) => setLogs((items) => [...items, `无法获取默认下载目录：${String(error)}`]))
  }, [settings.savePath, useSystemDownloadDir])

  useEffect(() => {
    if (!isTauri()) return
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
  }, [])

  useEffect(() => {
    if (!isTauri() || !sessionReady) return
    const timer = window.setTimeout(() => {
      void import('@tauri-apps/api/core').then(({ invoke }) => invoke('save_session', {
        session: { version: 1, tasks, logs: logs.slice(-200) },
      })).catch((error) => {
        const message = `无法保存会话记录：${String(error)}`
        setLogs((items) => items[items.length - 1] === message ? items : [...items.slice(-199), message])
      })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [logs, sessionReady, tasks])

  useEffect(() => {
    if (!isTauri()) return
    let unlisten: (() => void) | undefined
    void import('@tauri-apps/api/event').then(({ listen }) => listen<BridgeEvent>('task-event', (event) => {
      const payload = event.payload
      if (payload.type === 'log' && payload.message) setLogs((items) => [...items.slice(-199), payload.message!])
      if (!payload.taskId) return
      setTasks((items) => items.map((task) => {
        if (task.id !== payload.taskId) return task
        if (payload.type === 'metadata' && payload.title) return { ...task, title: payload.title }
        if (payload.type === 'progress') {
          if (task.status === 'cancelled') return task
          return {
            ...task, status: 'running', progress: payload.progress ?? task.progress,
            detail: payload.status ?? task.detail, success: payload.success ?? task.success,
            failed: payload.failed ?? task.failed, total: payload.total ?? task.total,
          }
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
      }))
    }).then((fn) => { unlisten = fn }))
    return () => unlisten?.()
  }, [])

  useEffect(() => {
    if (!reader) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setReader(null); return }
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      if (event.key === 'ArrowRight') { event.preventDefault(); void stepReader(1) }
      if (event.key === 'ArrowLeft') { event.preventDefault(); void stepReader(-1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function startTask(task: Task, action: 'download' | 'pdf', payload: object) {
    setTasks((items) => [task, ...items])
    setSelectedId(task.id)
    setLogs((items) => [...items, `已创建 ${action === 'download' ? '下载' : 'PDF'} 任务。`])
    if (!isTauri()) {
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
    const taskId = id()
    void startTask({
      id: taskId, kind: 'download', status: 'running', title: folderName.trim() || '正在识别作品标题', url,
      progress: 0, success: 0, failed: 0, total: 0, detail: '正在连接…', createdAt: new Date().toISOString(),
    }, 'download', {
      url, save_path: settings.savePath, folder_name: folderName,
      proxy_host: settings.proxyHost, proxy_port: settings.proxyPort,
      generate_pdf: settings.generatePdf, pdf_author: settings.pdfAuthor,
      site: settings.site, cookie: settings.cookie,
    })
  }

  function submitPdf(event: FormEvent) {
    event.preventDefault()
    const taskId = id()
    void startTask({
      id: taskId, kind: 'pdf', status: 'running', title: pdfName.trim() || '生成 PDF',
      progress: 0, success: 0, failed: 0, total: 0, detail: '正在读取图片文件夹…', createdAt: new Date().toISOString(),
    }, 'pdf', { folder_path: pdfFolder, output_name: pdfName, author: settings.pdfAuthor })
  }

  async function cancelSelected() {
    if (!selectedTask || !isTauri()) return
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      await invoke('cancel_task', { taskId: selectedTask.id })
      setTasks((items) => items.map((task) => task.id === selectedTask.id ? { ...task, status: 'cancelled', detail: '已停止任务。' } : task))
    } catch (error) {
      setLogs((items) => [...items, `无法停止任务：${String(error)}`])
    }
  }

  async function selectOrOpenTask(task: Task) {
    setSelectedId(task.id)
    if (!task.outputPath || !isTauri()) return
    const { invoke } = await import('@tauri-apps/api/core')
    try {
      await invoke('open_output', { path: task.outputPath })
    } catch (error) {
      setLogs((items) => [...items, `无法打开输出位置：${String(error)}`])
    }
  }

  async function loadList(tab: BrowseTab, cursor: string | null, stack: (string | null)[], index: number) {
    const token = ++browseRequest.current
    setBrowseLoading(true)
    setBrowseError('')
    try {
      const payload = tab === 'search'
        ? { query, categories, min_rating: Number(minRating) || 0, cursor, ...connection }
        : { favcat: Number(favcat), cursor, ...connection }
      const data = await engineRequest<GalleryListResult>(tab === 'search' ? 'search' : 'favorites', payload)
      if (browseRequest.current !== token) return
      setResults(data.galleries)
      setNextCursor(data.nextCursor)
      setTotalText(data.totalText ?? '')
      setCursors(stack)
      setCursorIndex(index)
    } catch (error) {
      if (browseRequest.current !== token) return
      setBrowseError(errorMessage(error))
      setResults([])
      setNextCursor(null)
      setTotalText('')
      setCursors([null])
      setCursorIndex(0)
    } finally {
      if (browseRequest.current === token) setBrowseLoading(false)
    }
  }

  function switchTab(tab: BrowseTab) {
    browseRequest.current += 1
    setBrowseTab(tab)
    setBrowseLoading(false)
    setResults([])
    setNextCursor(null)
    setTotalText('')
    setCursors([null])
    setCursorIndex(0)
    setBrowseError('')
  }

  function toggleCategory(name: string) {
    setCategories((current) => current.includes(name)
      ? current.filter((item) => item !== name)
      : [...current, name])
  }

  async function openDetail(item: GalleryItem) {
    const token = ++detailRequest.current
    setDetailLoading(true)
    setDetail(null)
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
    setDetailLoading(false)
  }

  function downloadGallery(galleryUrl: string, title: string) {
    const taskId = id()
    void startTask({
      id: taskId, kind: 'download', status: 'running', title: title || '正在识别作品标题', url: galleryUrl,
      progress: 0, success: 0, failed: 0, total: 0, detail: '正在连接…', createdAt: new Date().toISOString(),
    }, 'download', {
      url: galleryUrl, save_path: settings.savePath, folder_name: '',
      proxy_host: settings.proxyHost, proxy_port: settings.proxyPort,
      generate_pdf: settings.generatePdf, pdf_author: settings.pdfAuthor,
      site: settings.site, cookie: settings.cookie,
    })
    setDetail(null)
    setSection('downloads')
  }

  async function loadReaderPage(gallery: GalleryDetail, index: number) {
    const token = ++readerRequest.current
    setJumpValue(String(index))
    setReader((current) => current ? { ...current, index, loading: true, error: undefined, dataUrl: undefined } : current)
    try {
      const pageUrl = gallery.thumbnails.find((item) => item.index === index)?.url
      const data = await engineRequest<ReaderPageResult>('reader_page', {
        gallery_url: gallery.galleryUrl, index, page_url: pageUrl, ...connection,
      })
      if (readerRequest.current !== token) return
      setReader((current) => current ? { ...current, index: data.index, dataUrl: data.dataUrl, loading: false, error: undefined } : current)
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
    setReader(null)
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

  const nav = [
    ['browse', Search, '搜索浏览'], ['downloads', Download, '下载队列'],
    ['pdf', FileOutput, 'PDF 工具'], ['history', Clock3, '历史记录'], ['settings', Settings2, '偏好设置'],
  ] as const
  const sectionTitle = {
    browse: '搜索浏览', downloads: '下载队列', pdf: 'PDF 工具', history: '任务历史', settings: '偏好设置',
  }[section]

  return <>
    <main className={shellClassName ? `app-shell ${shellClassName}` : 'app-shell'}>
      <aside className="sidebar">
        <Brand />
        <nav>{nav.map(([key, Icon, label]) => <button key={key} className={section === key ? 'nav-item active' : 'nav-item'} onClick={() => setSection(key)}><Icon size={17}/><span>{label}</span>{key === 'downloads' && activeCount > 0 && <em>{activeCount}</em>}</button>)}</nav>
      </aside>

      <section className="workspace">
        <header className="topbar"><h1>{sectionTitle}</h1><div className="topbar-actions"><button className="icon-button" aria-label="打开设置" onClick={() => setSection('settings')}><SlidersHorizontal size={18}/></button></div></header>

        {section === 'browse' && <>
          <div className="browse-tabs">
            <button className={browseTab === 'search' ? 'browse-tab active' : 'browse-tab'} onClick={() => switchTab('search')}><Search size={15}/>搜索</button>
            <button className={browseTab === 'favorites' ? 'browse-tab active' : 'browse-tab'} onClick={() => switchTab('favorites')}><Star size={15}/>收藏夹</button>
          </div>

          {browseTab === 'search' && <form className="browse-form" onSubmit={(event) => { event.preventDefault(); void loadList('search', null, [null], 0) }}>
            <div className="browse-search-line">
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="关键词或标签，如 language:chinese female:swimsuit" aria-label="搜索关键词"/>
              <select value={minRating} onChange={(event) => setMinRating(event.target.value)} aria-label="最低评分">
                <option value="0">不限评分</option>
                <option value="2">2 星以上</option>
                <option value="3">3 星以上</option>
                <option value="4">4 星以上</option>
                <option value="5">5 星</option>
              </select>
              <button className="primary-button" type="submit" disabled={browseLoading}>{browseLoading ? <LoaderCircle size={16} className="spin"/> : <Search size={16}/>}搜索</button>
            </div>
            <div className="category-chips">
              {CATEGORY_NAMES.map((name) => <button type="button" key={name} className={categories.includes(name) ? 'chip active' : 'chip'} onClick={() => toggleCategory(name)}>{name}</button>)}
            </div>
          </form>}

          {browseTab === 'favorites' && <form className="browse-form favorites-form" onSubmit={(event) => { event.preventDefault(); void loadList('favorites', null, [null], 0) }}>
            <div className="browse-search-line">
              <select value={favcat} onChange={(event) => setFavcat(event.target.value)} aria-label="收藏夹分类">
                {Array.from({ length: 10 }, (_, index) => <option key={index} value={index}>收藏夹 {index}</option>)}
              </select>
              <button className="primary-button" type="submit" disabled={browseLoading}>{browseLoading ? <LoaderCircle size={16} className="spin"/> : <Star size={16}/>}读取收藏夹</button>
            </div>
            {!settings.cookie.trim() && <p className="setting-note"><AlertCircle size={14}/>收藏夹需要登录 Cookie，请在偏好设置中填写站点 Cookie。</p>}
          </form>}

          <div className="browse-status">
            <span>{browseLoading ? '正在加载…' : totalText || (results.length ? `第 ${cursorIndex + 1} 页 · ${results.length} 个结果` : '')}</span>
            {results.length > 0 && <div className="pager">
              <button className="ghost-button" disabled={cursorIndex === 0 || browseLoading} onClick={() => { const index = cursorIndex - 1; void loadList(browseTab, cursors[index], cursors, index) }}><ChevronLeft size={14}/>上一页</button>
              <button className="ghost-button" disabled={!nextCursor || browseLoading} onClick={() => { const stack = cursors.slice(0, cursorIndex + 1).concat(nextCursor); const index = cursorIndex + 1; void loadList(browseTab, nextCursor, stack, index) }}>下一页<ChevronRight size={14}/></button>
            </div>}
          </div>
          {browseError && <p className="browse-error"><AlertCircle size={15}/>{browseError}</p>}

          {!browseLoading && results.length === 0 && !browseError && <div className="browse-empty"><Search size={26}/><p>{browseTab === 'search' ? '输入关键词开始搜索，或直接搜索留空浏览最新画廊。' : '选择收藏夹后点击“读取收藏夹”。'}</p></div>}

          <div className="gallery-grid">
            {results.map((item) => <article className="gallery-card" key={item.galleryUrl} onClick={() => void openDetail(item)}>
              <div className="gallery-thumb">
                {item.thumbnail ? <img src={item.thumbnail} alt="" loading="lazy"/> : <div className="thumb-placeholder"><BookOpen size={22}/></div>}
                {item.pages > 0 && <span className="thumb-badge">{item.pages} 页</span>}
              </div>
              <div className="gallery-body">
                <div className="gallery-meta"><span className="cat-tag">{item.category || 'Gallery'}</span>{item.posted && <span>{item.posted}</span>}</div>
                <h3 title={item.title}>{item.title}</h3>
                {item.uploader && <p>{item.uploader}</p>}
                <div className="gallery-actions">
                  <button className="ghost-button" onClick={(event) => { event.stopPropagation(); void openDetail(item) }}><BookOpen size={14}/>详情</button>
                  <button className="ghost-button accent" onClick={(event) => { event.stopPropagation(); downloadGallery(item.galleryUrl, item.title) }}><Download size={14}/>下载</button>
                </div>
              </div>
            </article>)}
          </div>
        </>}

        {section === 'downloads' && <>
          <form className="create-task" onSubmit={submitDownload}>
            <div className="task-number">01</div><div className="form-content"><label htmlFor="url">作品地址（画廊或第一页链接）</label><input id="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://e-hentai.org/g/… 或 https://e-hentai.org/s/…" autoComplete="off" required/><div className="inline-options"><input id="name" value={folderName} onChange={(event) => setFolderName(event.target.value)} placeholder="可选：自定义文件夹名称"/><label className="check"><input type="checkbox" checked={settings.generatePdf} onChange={(event) => setSettings({ ...settings, generatePdf: event.target.checked })}/><span>完成后生成 PDF</span></label></div></div><button className="primary-button" type="submit"><Plus size={18}/>创建任务</button>
          </form>
          <section className="task-list" aria-label="下载任务"><div className="section-line"><span>任务</span><span>{tasks.length} 个任务</span></div>{tasks.map((task) => <button key={task.id} className={selectedId === task.id ? 'task-row selected' : 'task-row'} onClick={() => void selectOrOpenTask(task)} title={task.outputPath ? '打开输出位置' : undefined}><div className={`status-dot ${task.status}`}/><div className="task-main"><strong>{restoreTaskTitle(task).title}</strong><span>{task.detail}</span></div><div className="task-progress"><div><span>{task.total ? `${task.success}/${task.total} 页` : statusLabel(task)}</span><b>{Math.round(task.progress)}%</b></div><div className="track"><i style={{ width: `${task.progress}%` }}/></div></div><ChevronRight size={17}/></button>)}</section>
        </>}

        {section === 'pdf' && <form className="tool-form" onSubmit={submitPdf}><div className="tool-intro"><span className="tool-icon"><FileOutput size={23}/></span><div><h2>从图片文件夹生成 PDF</h2><p>按自然排序合并 JPG、PNG、WebP 图片。</p></div></div><label>图片文件夹<input value={pdfFolder} onChange={(event) => setPdfFolder(event.target.value)} placeholder="D:\\Manga\\作品名称" required/></label><label>输出文件名<input value={pdfName} onChange={(event) => setPdfName(event.target.value)} placeholder="留空则使用文件夹名称"/></label><button className="primary-button" type="submit"><FileOutput size={18}/>生成 PDF</button></form>}

        {section === 'history' && <section className="task-list" aria-label="已保存任务"><div className="section-line"><span>已保存任务</span><span>{tasks.length} 项</span></div>{tasks.map((task) => <button key={task.id} className="task-row" onClick={() => { setSection('downloads'); void selectOrOpenTask(task) }} title={task.outputPath ? '打开输出位置' : undefined}><div className={`status-dot ${task.status}`}/><div className="task-main"><strong>{restoreTaskTitle(task).title}</strong><span>{task.detail}</span></div><div className="task-progress"><div><span>{task.total ? `${task.success}/${task.total} 页` : statusLabel(task)}</span><b>{Math.round(task.progress)}%</b></div><div className="track"><i style={{ width: `${task.progress}%` }}/></div></div><ChevronRight size={17}/></button>)}</section>}

        {section === 'settings' && <section className="settings-form"><div className="section-line"><span>下载设置</span></div><label>默认保存位置<input value={settings.savePath} onChange={(event) => setSettings({ ...settings, savePath: event.target.value })}/></label><div className="two-column"><label>代理主机（留空表示直连）<input value={settings.proxyHost} placeholder="留空表示直连" onChange={(event) => setSettings({ ...settings, proxyHost: event.target.value })}/></label><label>代理端口<input value={settings.proxyPort} onChange={(event) => setSettings({ ...settings, proxyPort: event.target.value })}/></label></div><label>站点<select value={settings.site} onChange={(event) => setSettings({ ...settings, site: event.target.value as SiteId })}><option value="e-hentai">e-hentai.org</option><option value="ex-hentai">ex-hentai.org</option></select></label><label>站点 Cookie（ex-hentai 与收藏夹需要）<textarea rows={3} value={settings.cookie} onChange={(event) => setSettings({ ...settings, cookie: event.target.value })} placeholder="igneous=…; ipb_member_id=…; ipb_pass_hash=…"/></label><label>PDF 作者（可选）<input value={settings.pdfAuthor} onChange={(event) => setSettings({ ...settings, pdfAuthor: event.target.value })}/></label><p className="setting-note"><AlertCircle size={15}/>Cookie 仅保存在本机设置中，用于 ex-hentai 访问与收藏夹浏览。</p></section>}
      </section>

      <aside className="inspector"><div className="inspector-title"><span>任务详情</span>{selectedTask?.status === 'running' && <button className="quiet-button" onClick={() => void cancelSelected()}><X size={15}/>停止</button>}</div>{selectedTask && <><ProgressRing value={selectedTask.progress}/><div className="inspect-copy"><span className={`pill ${selectedTask.status}`}>{selectedTask.status === 'completed' ? <Check size={13}/> : selectedTask.status === 'failed' ? <AlertCircle size={13}/> : <LoaderCircle size={13}/>} {statusLabel(selectedTask)}</span><h2>{restoreTaskTitle(selectedTask).title}</h2><p>{selectedTask.detail}</p></div><dl><div><dt>成功</dt><dd>{selectedTask.success}</dd></div><div><dt>失败</dt><dd className={selectedTask.failed ? 'danger' : ''}>{selectedTask.failed}</dd></div><div><dt>总页数</dt><dd>{selectedTask.total || '—'}</dd></div></dl>{selectedTask.outputPath && <button className="path-button" onClick={() => void selectOrOpenTask(selectedTask)} title="打开输出位置"><FolderOpen size={16}/>{selectedTask.outputPath}</button>}</>}<div className="log-panel"><div><span>活动记录</span><button onClick={() => navigator.clipboard.writeText(logs.join('\n'))} aria-label="复制日志"><Copy size={14}/></button></div><pre>{logs.slice(-8).join('\n')}</pre></div></aside>
    </main>

    {(detail || detailLoading) && <div className="modal-overlay" onClick={closeDetail}>
      <div className="modal detail-modal" onClick={(event) => event.stopPropagation()}>
        <header className="modal-head">
          <h2>{detail ? detail.title : '正在读取画廊详情…'}</h2>
          <button className="icon-button" aria-label="关闭详情" onClick={closeDetail}><X size={18}/></button>
        </header>
        {detailLoading && <div className="modal-loading"><LoaderCircle size={22} className="spin"/><span>正在读取画廊详情…</span></div>}
        {detail && <>
          <div className="detail-meta">
            <span className="cat-tag">{detail.category || 'Gallery'}</span>
            <span>{detail.pages} 页</span>
            {typeof detail.rating === 'number' && <span><Star size={13}/> {detail.rating.toFixed(2)}{detail.ratingCount ? ` (${detail.ratingCount})` : ''}</span>}
            {detail.uploader && <span>上传者：{detail.uploader}</span>}
            {detail.posted && <span>{detail.posted}</span>}
            {detail.language && <span>{detail.language}</span>}
            {detail.fileSize && <span>{detail.fileSize}</span>}
            {detail.favorited && <span>收藏 {detail.favorited}</span>}
          </div>
          <div className="detail-actions">
            <button className="primary-button" onClick={() => downloadGallery(detail.galleryUrl, detail.title)}><Download size={16}/>下载全部</button>
            <button className="ghost-button" onClick={() => openReader(detail, 1)}><BookOpen size={15}/>开始阅读</button>
          </div>
          {detail.tags.length > 0 && <div className="tag-list">{detail.tags.map((tag) => <span className="tag-chip" key={`${tag.namespace}:${tag.tag}`}>{tag.namespace ? `${tag.namespace}: ` : ''}{tag.tag}</span>)}</div>}
          <div className="detail-thumbs-head"><span>页面缩略图（前 {detail.thumbnails.length} / {detail.pages} 页）</span></div>
          <div className="detail-thumbs">
            {detail.thumbnails.map((thumb) => <button key={thumb.index} className="page-thumb-button" onClick={() => openReader(detail, thumb.index)} title={`阅读第 ${thumb.index} 页`}>
              {thumb.thumb?.sprite
                ? <span className="page-thumb" style={{ width: thumb.thumb.width || 120, height: thumb.thumb.height || 160, backgroundImage: `url(${thumb.thumb.sprite})`, backgroundPosition: `-${thumb.thumb.x || 0}px -${thumb.thumb.y || 0}px` }}/>
                : <span className="page-thumb placeholder"/>}
              <span>{thumb.index}</span>
            </button>)}
          </div>
        </>}
      </div>
    </div>}

    {reader && <div className="modal-overlay reader-overlay">
      <div className="reader-modal">
        <header className="reader-bar">
          <button className="icon-button" aria-label="关闭阅读器" onClick={closeReader}><X size={18}/></button>
          <strong title={reader.gallery.title}>{reader.gallery.title}</strong>
          <div className="reader-controls">
            <button className="ghost-button" disabled={reader.index <= 1 || reader.loading} onClick={() => void stepReader(-1)}><ChevronLeft size={15}/>上一页</button>
            <form className="jump-form" onSubmit={submitJump}>
              <input value={jumpValue} onChange={(event) => setJumpValue(event.target.value.replace(/[^\d]/g, ''))} aria-label="跳转到页码"/>
              <span>/ {Math.max(1, reader.gallery.pages)}</span>
            </form>
            <button className="ghost-button" disabled={reader.index >= Math.max(1, reader.gallery.pages) || reader.loading} onClick={() => void stepReader(1)}>下一页<ChevronRight size={15}/></button>
          </div>
        </header>
        <div className="reader-stage">
          {reader.loading && <div className="reader-status"><LoaderCircle size={22} className="spin"/><span>正在加载第 {reader.index} 页…</span></div>}
          {!reader.loading && reader.error && <div className="reader-status error"><AlertCircle size={22}/><span>{reader.error}</span><button className="ghost-button" onClick={() => void loadReaderPage(reader.gallery, reader.index)}>重试</button></div>}
          {!reader.loading && !reader.error && reader.dataUrl && <img src={reader.dataUrl} alt={`第 ${reader.index} 页`}/>}
        </div>
      </div>
    </div>}
  </>
}
