export type TaskStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export interface Task {
  id: string
  kind: 'download' | 'pdf'
  status: TaskStatus
  title: string
  url?: string
  progress: number
  success: number
  failed: number
  total: number
  detail: string
  outputPath?: string
  createdAt: string
}

export interface BridgeEvent {
  type: 'started' | 'metadata' | 'progress' | 'log' | 'completed' | 'error'
  taskId?: string
  kind?: 'download' | 'pdf'
  title?: string
  progress?: number
  status?: string
  success?: number
  failed?: number
  total?: number
  message?: string
  error?: string
  outputPath?: string
  failedUrls?: string[]
}

export type SiteId = 'e-hentai' | 'ex-hentai'

export interface AppSettings {
  savePath: string
  proxyEnabled: boolean
  proxyHost: string
  proxyPort: string
  generatePdf: boolean
  pdfAuthor: string
  site: SiteId
  cookie: string
}

export interface GalleryItem {
  galleryUrl: string
  gid: string
  token: string
  title: string
  category: string
  thumbnail?: string
  pages: number
  uploader?: string
  posted?: string
  tags?: string[]
  rating?: number | null
}

export interface GalleryListResult {
  galleries: GalleryItem[]
  nextCursor: string | null
  prevCursor: string | null
  totalText: string
}

export interface GalleryTag {
  namespace: string
  tag: string
}

export interface GalleryThumb {
  index: number
  url: string
  filename?: string
  thumb?: {
    sprite?: string
    x?: number
    y?: number
    width?: number
    height?: number
  }
}

export interface GalleryDetail {
  galleryUrl: string
  gid: string
  token: string
  title: string
  category: string
  pages: number
  uploader?: string
  posted?: string
  language?: string
  fileSize?: string
  favorited?: string
  rating?: number | null
  ratingCount?: number
  tags: GalleryTag[]
  thumbnails: GalleryThumb[]
  firstPageUrl?: string | null
  thumbPages: number
}

export interface ReaderPageResult {
  index: number
  pageUrl: string
  size?: number
  file?: string
  dataUrl?: string
  cached?: boolean
}

export interface EngineResponse {
  requestId: string
  ok: boolean
  data?: unknown
  error?: string
}

export interface LoginEvent {
  status: 'success' | 'cancelled' | 'error'
  cookie?: string
  error?: string
}
