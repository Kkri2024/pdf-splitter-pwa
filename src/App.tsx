import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  Archive,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileCheck2,
  FileImage,
  FileOutput,
  FileText,
  History as HistoryIcon,
  Info,
  Layers3,
  ListChecks,
  ListRestart,
  LockKeyhole,
  MoreHorizontal,
  PackageOpen,
  RefreshCw,
  Redo2,
  RotateCcw,
  RotateCw,
  Scissors,
  Settings2,
  Share2,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pageOwner, removeOwnedEntries, toggleSourcePages, orderPagesBySources } from './lib/workspaceLogic'
import { ImageStitchWorkspace } from './components/ImageStitchWorkspace'
import { ImageToolsWorkspace } from './components/ImageToolsWorkspace'
import type { ImageDestination, ImageIntake, ImageTool } from './lib/imageTools'
import { PageEditorGrid } from './components/PageEditorGrid'
import { PdfUploadArea } from './components/PdfUploadArea'
import { copyPdfToClipboard, createFilesZip, createZip, downloadPdf, sharePdf, triggerDownload } from './lib/download'
import { formatFileSize } from './lib/format'
import {
  appendHistory,
  clearHistory,
  loadHistory,
  removeHistory,
  type HistoryEntry,
} from './lib/history'
import {
  loadPdfForPreview,
  renderPagePreview,
  renderThumbnail,
  type Thumbnail,
} from './lib/pdfPreview'
import {
  getPdfBaseName,
  PdfSplitError,
  parseRangeSpec,
  type OutputPageMeta,
  type SplitMode,
  type SplitOutput,
} from './lib/pdfSplitter'
import {
  getImageExportLabel,
  renderOutputImages,
  type ImageExportFormat,
} from './lib/imageExport'
import {
  createEditedExportJob,
  createOutputJobs,
  createPageEditState,
  pageEditReducer,
  rangesToSelectedIds,
  selectedIdsToRangeSpec,
  type EditablePage,
  type SelectionOutputMode,
} from './lib/pageEditor'
import { processMergeJobInWorker, processPdfJobsInWorker } from './lib/pdfWorkerClient'
import type { MergePage, MergeSourceDocument } from './lib/pdfMerger'
import { getThumbnailConcurrency, trimThumbnailUrls } from './lib/thumbnailCache'
import {
  getBulkDownloadLabel,
  isRemainderOutput,
  shouldDownloadOutputDirectly,
} from './lib/uiLogic'

interface SourcePdf {
  file: File
  bytes: Uint8Array
  pageCount: number
}

interface MergeSourcePdf extends MergeSourceDocument {
  file: File
  pageCount: number
}

type BusyState = 'idle' | 'loading' | 'splitting' | 'zipping' | 'merging'
type WorkspaceMode = 'split' | 'merge'
type ExportFormat = 'pdf' | ImageExportFormat

interface PreviewContext {
  pages: OutputPageMeta[]
  index: number
  label: string
  mode: WorkspaceMode
}

const modeOptions: Array<{ value: SplitMode; label: string; description: string }> = [
  { value: 'fixed', label: '每 N 页', description: '按固定页数分组' },
  { value: 'each', label: '逐页分割', description: '每页单独生成' },
  { value: 'custom', label: '选择页/范围', description: '指定页码范围' },
]

const workspaceOptions: Array<{ value: WorkspaceMode; label: string; description: string }> = [
  { value: 'split', label: '分割单个 PDF', description: '按页数或范围拆分一个文件' },
  { value: 'merge', label: '多 PDF 合并', description: '从多个文件选页后合并' },
]

const exportFormatOptions: Array<{ value: ExportFormat; label: string; description: string }> = [
  { value: 'pdf', label: 'PDF', description: '保留可编辑文档' },
  { value: 'jpeg', label: 'JPG', description: '适合分享预览' },
  { value: 'png', label: 'PNG', description: '适合高清图片' },
]

const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

const cx = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ')

const ui = {
  appShell: 'mesh-background relative isolate flex min-h-screen flex-col overflow-x-hidden text-ink',
  topbar: 'site-header',
  brand: 'site-brand',
  brandMark: 'site-brand-mark',
  topbarActions: 'site-header-actions',
  statusChip: 'flex min-h-8 items-center gap-1.5 rounded-lg border border-success/10 bg-success-soft/90 px-2.5 text-xs font-semibold text-success max-[540px]:hidden',
  topButton: 'tooltip-button [&>svg]:shrink-0 flex h-11 items-center gap-1.5 whitespace-nowrap rounded-[10px] border border-transparent bg-transparent px-3 text-sm text-muted tabular-nums transition-colors duration-150 hover:bg-slate-100 hover:text-ink active:bg-slate-200 max-[540px]:size-11 max-[540px]:justify-center max-[540px]:px-2 max-[540px]:[&>span]:hidden',
  workspace: 'site-workspace',
  glassPanel: 'rounded-2xl border border-line bg-white transition-colors duration-150',
  sectionHeading: 'flex min-w-0 items-center gap-3 [&>div]:min-w-0 [&_h2]:text-balance',
  iconButton: 'tooltip-button grid size-11 shrink-0 place-items-center rounded-[10px] border-0 bg-transparent text-muted transition-colors duration-150 hover:bg-slate-100 hover:text-ink disabled:text-control-muted disabled:pointer-events-none',
  primaryButton: 'tooltip-button inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-[10px] border border-transparent bg-brand px-5 text-sm font-medium text-white tabular-nums transition-colors duration-150 hover:bg-brand-hover active:bg-brand-hover disabled:pointer-events-none disabled:bg-slate-200 disabled:text-muted',
  secondaryButton: 'tooltip-button whitespace-nowrap [&>svg]:shrink-0 inline-flex min-h-11 items-center justify-center gap-2 rounded-[10px] border border-line bg-white px-3 text-sm font-medium text-ink transition-colors duration-150 hover:border-brand/25 hover:bg-brand-soft hover:text-brand disabled:pointer-events-none disabled:border-line disabled:bg-slate-50 disabled:text-control-muted',
  quietButton: 'tooltip-button whitespace-nowrap inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-transparent px-2.5 text-sm font-medium text-muted transition-colors duration-150 hover:bg-brand-soft hover:text-brand disabled:pointer-events-none disabled:text-control-muted',
  stepNumber: 'section-heading-symbol grid size-[34px] shrink-0 place-items-center rounded-[10px] bg-brand-soft text-sm font-semibold text-brand',
  thumbnail: 'group/thumb relative m-0 min-w-0 cursor-zoom-in overflow-hidden rounded-[5px] border-0 bg-white p-0 shadow-[0_6px_18px_rgba(31,43,58,.1)] transition-[transform,box-shadow] duration-150 hover:-translate-y-0.5 hover:shadow-[0_12px_26px_rgba(31,43,58,.16)]',
  toast: 'fixed bottom-[max(22px,env(safe-area-inset-bottom))] left-1/2 z-80 flex min-h-13 -translate-x-1/2 items-center gap-2.5 rounded-lg bg-[#262a31] px-3.5 py-2 text-[13px] text-white shadow-[0_14px_38px_rgba(0,0,0,.22)] animate-fade-in max-[540px]:bottom-[max(12px,env(safe-area-inset-bottom))] max-[540px]:w-[calc(100%-24px)]',
}

function getErrorMessage(error: unknown): string {
  if (error instanceof PdfSplitError || error instanceof Error) return error.message
  return '操作失败，请重新选择文件后再试'
}

function createMergePages(source: MergeSourcePdf): MergePage[] {
  return Array.from({ length: source.pageCount }, (_, sourcePageIndex) => ({
    id: `${source.id}-page-${sourcePageIndex + 1}`,
    sourceId: source.id,
    sourceName: source.name,
    sourcePageIndex,
    rotation: 0 as const,
  }))
}

function App() {
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('split')
  const [imageWorkspace, setImageWorkspace] = useState(false)
  const [imageTool, setImageTool] = useState<ImageTool | null>(null)
  const auxiliaryActive = imageWorkspace || imageTool !== null
  const [imageIntakes, setImageIntakes] = useState<Partial<Record<ImageDestination, ImageIntake>>>({})
  const [stitchBusy, setStitchBusy] = useState(false)
  const [pdfImageBusy, setPdfImageBusy] = useState(false)
  const [convertBusy, setConvertBusy] = useState(false)
  const [source, setSource] = useState<SourcePdf | null>(null)
  const [mergeSources, setMergeSources] = useState<MergeSourcePdf[]>([])
  const [mergeSelectedPages, setMergeSelectedPages] = useState<MergePage[]>([])
  const [mergeOutputs, setMergeOutputs] = useState<SplitOutput[]>([])
  const [thumbnails, setThumbnails] = useState<Record<string, Thumbnail>>({})
  const [editState, dispatchEdit] = useReducer(pageEditReducer, 0, createPageEditState)
  const [mode, setMode] = useState<SplitMode>('fixed')
  const [pagesPerFile, setPagesPerFile] = useState('5')
  const [rangeSpec, setRangeSpec] = useState('')
  const [selectionOutputMode, setSelectionOutputMode] = useState<SelectionOutputMode>('segments')
  const [outputs, setOutputs] = useState<SplitOutput[]>([])
  const [outputSnapshot, setOutputSnapshot] = useState<{ signature: string; mode: SplitMode; chunkSize: number } | null>(null)
  const [busy, setBusy] = useState<BusyState>('idle')
  const [progress, setProgress] = useState({ current: 0, total: 0 })
  const [zipProgress, setZipProgress] = useState(0)
  const [imageProgress, setImageProgress] = useState({ current: 0, total: 0 })
  const [exportFormats, setExportFormats] = useState<Record<WorkspaceMode, ExportFormat>>({ split: 'pdf', merge: 'pdf' })
  const exportFormat = exportFormats[workspaceMode]
  const setExportFormat = useCallback((format: ExportFormat) => setExportFormats(current => ({ ...current, [workspaceMode]: format })), [workspaceMode])
  const [errors, setErrors] = useState({ split: '', merge: '' })
  const error = errors[workspaceMode]
  const setError = useCallback((message: string) => setErrors(current => ({ ...current, [workspaceMode]: message })), [workspaceMode])
  const [thumbnailSize, setThumbnailSize] = useState<'small' | 'medium' | 'large'>('medium')
  const [pageOrderEdited, setPageOrderEdited] = useState(false)
  const [mobileSourceId, setMobileSourceId] = useState<string | null>(null)
  const [narrowLayout, setNarrowLayout] = useState(() => window.innerWidth < 900)
  const [copyNameOutput, setCopyNameOutput] = useState<SplitOutput | null>(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [showInstallHelp, setShowInstallHelp] = useState(false)
  const [editorExpanded, setEditorExpanded] = useState(false)
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>(() => loadHistory())
  const [showHistory, setShowHistory] = useState(false)
  const [confirmClearHistory, setConfirmClearHistory] = useState(false)
  const [mobileSplitSettingsOpen, setMobileSplitSettingsOpen] = useState(false)
  const [mobileMergeOrderOpen, setMobileMergeOrderOpen] = useState(false)
  const [activePlanJobIndex, setActivePlanJobIndex] = useState<number | null>(null)
  const [previewContext, setPreviewContext] = useState<PreviewContext | null>(null)
  const [previewImage, setPreviewImage] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [copyNotice, setCopyNotice] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const mergeInputRef = useRef<HTMLInputElement>(null)
  const pagesPerFileRef = useRef<HTMLInputElement>(null)
  const rangeInputRef = useRef<HTMLInputElement>(null)
  const historyDialogRef = useRef<HTMLElement>(null)
  const previewDialogRef = useRef<HTMLDivElement>(null)
  const installDialogRef = useRef<HTMLDivElement>(null)
  const mergeOrderRef = useRef<HTMLElement>(null)
  const generationRef = useRef({ split: 0, merge: 0 })
  const splitSettingsRef = useRef<HTMLElement>(null)
  const sourceDialogRef = useRef<HTMLDivElement>(null)
  const dialogOpenersRef = useRef(new Map<string, HTMLElement>())
  const dialogFocusRef = useRef(new Map<string, HTMLElement>())
  const openDialogsRef = useRef(new Set<string>())
  const previewDocumentRef = useRef<PDFDocumentProxy | null>(null)
  const mergeDocumentsRef = useRef<Map<string, PDFDocumentProxy>>(new Map())
  const thumbnailUrlsRef = useRef<Map<string, string>>(new Map())
  const thumbnailKeysRef = useRef<Map<string, string>>(new Map())
  const thumbnailRequestedKeysRef = useRef<Map<string, string>>(new Map())
  const thumbnailQueueRef = useRef<OutputPageMeta[]>([])
  const thumbnailActiveRef = useRef(0)
  const thumbnailInFlightRef = useRef(new Set<string>())
  const pagePreviewUrlRef = useRef('')
  const pagePreviewGenerationRef = useRef(0)
  const touchStartXRef = useRef<number | null>(null)
  const resultsRef = useRef<HTMLElement>(null)
  const pendingResultScrollRef = useRef<WorkspaceMode | null>(null)
  const processingCancelRef = useRef<(() => void) | null>(null)

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW()

  const sourcePanelPages = useMemo(() => {
    const source = mergeSources.find(item => item.id === mobileSourceId)
    return source ? createMergePages(source) : []
  }, [mergeSources, mobileSourceId])
  const previewPage = previewContext?.pages[previewContext.index] ?? null
  const activeDialog = previewPage && previewContext
    ? 'preview'
    : showInstallHelp
      ? 'install'
      : showHistory
        ? 'history'
        : mobileSourceId ? 'source' : narrowLayout && mobileMergeOrderOpen ? 'order' : narrowLayout && mobileSplitSettingsOpen ? 'settings' : null

  openDialogsRef.current = new Set([
    ...(previewPage && previewContext ? ['preview'] : []),
    ...(showInstallHelp ? ['install'] : []),
    ...(showHistory ? ['history'] : []),
    ...(mobileSourceId ? ['source'] : []),
    ...(narrowLayout && mobileMergeOrderOpen ? ['order'] : []),
    ...(narrowLayout && mobileSplitSettingsOpen ? ['settings'] : []),
  ])

  useEffect(() => {
    const media = window.matchMedia('(width < 900px)')
    const update = () => setNarrowLayout(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const closePagePreview = useCallback(() => {
    pagePreviewGenerationRef.current += 1
    if (pagePreviewUrlRef.current) URL.revokeObjectURL(pagePreviewUrlRef.current)
    pagePreviewUrlRef.current = ''
    setPreviewImage('')
    setPreviewLoading(false)
    setPreviewContext(null)
  }, [])

  const cleanupPreview = useCallback((owner: WorkspaceMode = 'split') => {
    generationRef.current[owner] += 1
    thumbnailQueueRef.current = thumbnailQueueRef.current.filter(page => pageOwner(page.id) !== owner)
    removeOwnedEntries(thumbnailUrlsRef.current, owner, url => URL.revokeObjectURL(url))
    removeOwnedEntries(thumbnailKeysRef.current, owner)
    removeOwnedEntries(thumbnailRequestedKeysRef.current, owner)
    setThumbnails(current => Object.fromEntries(Object.entries(current).filter(([id]) => pageOwner(id) !== owner)))
    if (owner === 'split') {
      if (previewDocumentRef.current) void previewDocumentRef.current.destroy()
      previewDocumentRef.current = null
    } else {
      mergeDocumentsRef.current.forEach(document => void document.destroy())
      mergeDocumentsRef.current.clear()
    }
    closePagePreview()
  }, [closePagePreview])

  const clearAll = useCallback(() => {
    if (busy !== 'idle' || !window.confirm('移除分割区当前文件及其编辑和生成结果？合并区不受影响。')) return
    cleanupPreview('split')
    setSource(null)
    setOutputs([])
    setError('')
    setBusy('idle')
    setProgress({ current: 0, total: 0 })
    setZipProgress(0)
    setImageProgress({ current: 0, total: 0 })
    setExportFormat('pdf')
    setEditorExpanded(false)
    dispatchEdit({ type: 'initialize', pageCount: 0 })
    if (inputRef.current) inputRef.current.value = ''
  }, [busy, cleanupPreview, setError, setExportFormat])

  useEffect(() => {
    const handleOnline = () => setOnline(true)
    const handleOffline = () => setOnline(false)
    const handleInstallPrompt = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(event as BeforeInstallPromptEvent)
    }
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('beforeinstallprompt', handleInstallPrompt)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('beforeinstallprompt', handleInstallPrompt)
    }
  }, [])

  useEffect(() => () => {
    generationRef.current.split += 1
    generationRef.current.merge += 1
    processingCancelRef.current?.()
    thumbnailUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
    if (pagePreviewUrlRef.current) URL.revokeObjectURL(pagePreviewUrlRef.current)
    if (previewDocumentRef.current) void previewDocumentRef.current.destroy()
    mergeDocumentsRef.current.forEach((document) => void document.destroy())
  }, [])

  useEffect(() => {
    if (!previewPage) return
    const previewDocument = previewPage.sourceId
      ? mergeDocumentsRef.current.get(previewPage.sourceId)
      : previewDocumentRef.current
    if (!previewDocument) return
    const previewGeneration = pagePreviewGenerationRef.current + 1
    pagePreviewGenerationRef.current = previewGeneration
    if (pagePreviewUrlRef.current) URL.revokeObjectURL(pagePreviewUrlRef.current)
    pagePreviewUrlRef.current = ''
    setPreviewImage('')
    setPreviewLoading(true)

    const targetWidth = Math.min(window.innerWidth - 48, 1120)
    void renderPagePreview(
      previewDocument,
      previewPage.sourcePageIndex + 1,
      targetWidth,
      () => previewGeneration !== pagePreviewGenerationRef.current,
      previewPage.rotation,
    ).then((preview) => {
      if (!preview || previewGeneration !== pagePreviewGenerationRef.current) {
        if (preview?.url) URL.revokeObjectURL(preview.url)
        return
      }
      pagePreviewUrlRef.current = preview.url
      setPreviewImage(preview.url)
      setPreviewLoading(false)
    }).catch((previewError) => {
      if (previewGeneration === pagePreviewGenerationRef.current) {
        setPreviewLoading(false)
        setError(getErrorMessage(previewError))
      }
    })
  }, [previewPage])

  useEffect(() => {
    if (!activeDialog) return

    const dialog = activeDialog === 'preview'
      ? previewDialogRef.current
      : activeDialog === 'install'
        ? installDialogRef.current
        : activeDialog === 'history' ? historyDialogRef.current
          : activeDialog === 'source' ? sourceDialogRef.current
            : activeDialog === 'order' ? mergeOrderRef.current : splitSettingsRef.current
    if (!dialog) return

    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    if (!dialogOpenersRef.current.has(activeDialog) && previouslyFocused) dialogOpenersRef.current.set(activeDialog, previouslyFocused)
    const background: HTMLElement[] = []
    let branch: HTMLElement = dialog
    while (branch.parentElement && branch !== document.body) {
      background.push(...Array.from(branch.parentElement.children).filter((element): element is HTMLElement => element instanceof HTMLElement && element !== branch))
      branch = branch.parentElement
    }
    const priorInert = background.map(element => element.inert)
    const previousOverflow = document.body.style.overflow
    background.forEach((element) => { element.inert = true })
    document.body.style.overflow = 'hidden'

    const getFocusableElements = () => Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )).filter(element => element.getClientRects().length > 0 && !element.closest('[inert]'))
    const focusFrame = window.requestAnimationFrame(() => {
      const remembered = dialogFocusRef.current.get(activeDialog)
      const initialFocus = (remembered?.isConnected && dialog.contains(remembered) ? remembered : null)
        ?? dialog.querySelector<HTMLElement>('[data-dialog-initial-focus]')
        ?? getFocusableElements()[0]
        ?? dialog
      initialFocus.focus({ preventScroll: true })
    })

    const handleDialogKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (activeDialog === 'preview') closePagePreview()
        else if (activeDialog === 'install') setShowInstallHelp(false)
        else if (activeDialog === 'history') setShowHistory(false)
        else if (activeDialog === 'source') setMobileSourceId(null)
        else if (activeDialog === 'order') setMobileMergeOrderOpen(false)
        else setMobileSplitSettingsOpen(false)
        return
      }
      if (event.key !== 'Tab') return

      const focusable = getFocusableElements()
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const activeElement = document.activeElement
      if (event.shiftKey && (activeElement === first || !dialog.contains(activeElement))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (activeElement === last || !dialog.contains(activeElement))) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleDialogKeyDown)
    return () => {
      if (document.activeElement instanceof HTMLElement && dialog.contains(document.activeElement)) dialogFocusRef.current.set(activeDialog, document.activeElement)
      window.cancelAnimationFrame(focusFrame)
      document.removeEventListener('keydown', handleDialogKeyDown)
      background.forEach((element, index) => { element.inert = priorInert[index] })
      document.body.style.overflow = previousOverflow
      if (!openDialogsRef.current.has(activeDialog)) {
        const opener = dialogOpenersRef.current.get(activeDialog)
        if (opener?.isConnected) opener.focus({ preventScroll: true })
        dialogOpenersRef.current.delete(activeDialog)
        dialogFocusRef.current.delete(activeDialog)
      }
    }
  }, [activeDialog, closePagePreview])

  useEffect(() => {
    if (!copyNotice || copyNameOutput) return
    const timer = window.setTimeout(() => setCopyNotice(''), 2_600)
    return () => window.clearTimeout(timer)
  }, [copyNotice, copyNameOutput])

  useEffect(() => {
    if ((outputs.length === 0 && mergeOutputs.length === 0) || pendingResultScrollRef.current !== workspaceMode) return
    pendingResultScrollRef.current = null
    const frame = window.requestAnimationFrame(() => {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      resultsRef.current?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [mergeOutputs.length, outputs.length, workspaceMode])

  useEffect(() => {
    if (!previewContext) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        setPreviewContext((current) => current && ({
          ...current,
          index: Math.max(0, current.index - 1),
        }))
      }
      if (event.key === 'ArrowRight') {
        setPreviewContext((current) => current && ({
          ...current,
          index: Math.min(current.pages.length - 1, current.index + 1),
        }))
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [previewContext])

  const runThumbnailQueue = useCallback(() => {
    const limit = getThumbnailConcurrency(window.matchMedia('(pointer: coarse)').matches)
    while (thumbnailActiveRef.current < limit && thumbnailQueueRef.current.length > 0) {
      const page = thumbnailQueueRef.current.shift()!
      const document = page.sourceId
        ? mergeDocumentsRef.current.get(page.sourceId)
        : previewDocumentRef.current
      if (!document) continue
      const key = `${page.sourcePageIndex}:${page.rotation}`
      if (thumbnailKeysRef.current.get(page.id) === key) continue
      thumbnailActiveRef.current += 1
      const owner = page.sourceId ? 'merge' : 'split'
      const generation = generationRef.current[owner]
      const requestId = `${owner}:${generation}:${page.id}:${key}`
      thumbnailInFlightRef.current.add(requestId)
      void renderThumbnail(
        document,
        page.sourcePageIndex + 1,
        page.rotation,
        limit === 1 ? 1.5 : 2,
        () => generation !== generationRef.current[owner],
      ).then((thumbnail) => {
        if (!thumbnail || generation !== generationRef.current[owner]) {
          if (thumbnail?.url) URL.revokeObjectURL(thumbnail.url)
          return
        }
        if (thumbnailRequestedKeysRef.current.get(page.id) !== key) {
          URL.revokeObjectURL(thumbnail.url)
          return
        }
        const previousUrl = thumbnailUrlsRef.current.get(page.id)
        if (previousUrl) URL.revokeObjectURL(previousUrl)
        thumbnailUrlsRef.current.delete(page.id)
        thumbnailUrlsRef.current.set(page.id, thumbnail.url)
        thumbnailKeysRef.current.set(page.id, key)
        setThumbnails((current) => ({ ...current, [page.id]: thumbnail }))

        trimThumbnailUrls(thumbnailUrlsRef.current).forEach(([oldestId, oldestUrl]) => {
          URL.revokeObjectURL(oldestUrl)
          thumbnailKeysRef.current.delete(oldestId)
          thumbnailRequestedKeysRef.current.delete(oldestId)
          setThumbnails((current) => {
            const next = { ...current }
            delete next[oldestId]
            return next
          })
        })
      }).catch((thumbnailError) => {
        if (generation === generationRef.current[owner] && (owner === 'split' || mergeDocumentsRef.current.has(page.sourceId!))) setErrors(current => ({ ...current, [owner]: getErrorMessage(thumbnailError) }))
      }).finally(() => {
        thumbnailInFlightRef.current.delete(requestId)
        thumbnailActiveRef.current -= 1
        runThumbnailQueue()
      })
    }
  }, [])

  const requestThumbnail = useCallback((page: OutputPageMeta) => {
    const key = `${page.sourcePageIndex}:${page.rotation}`
    if (thumbnailKeysRef.current.get(page.id) === key) {
      const url = thumbnailUrlsRef.current.get(page.id)
      if (url) {
        thumbnailUrlsRef.current.delete(page.id)
        thumbnailUrlsRef.current.set(page.id, url)
      }
      return
    }
    const owner = page.sourceId ? 'merge' : 'split'
    if (thumbnailInFlightRef.current.has(`${owner}:${generationRef.current[owner]}:${page.id}:${key}`)) return
    if (thumbnailQueueRef.current.some((queued) => queued.id === page.id && queued.rotation === page.rotation)) return
    thumbnailRequestedKeysRef.current.set(page.id, key)
    thumbnailQueueRef.current.push(page)
    runThumbnailQueue()
  }, [runThumbnailQueue])

  const processFile = useCallback(async (file?: File) => {
    if (!file || busy !== 'idle') return
    setError('')

    const looksLikePdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
    if (!looksLikePdf) {
      setError('请选择 PDF 文件')
      return
    }
    if (file.size === 0) {
      setError('文件为空，请选择有效的 PDF')
      return
    }

    if (source && (editState.past.length > 0 || outputs.length > 0) && !window.confirm('替换分割区文件将移除当前编辑和生成结果，合并区不受影响。继续？')) return
    setBusy('loading')
    const generation = generationRef.current.split

    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const loaded = await loadPdfForPreview(bytes)
      if (generation !== generationRef.current.split) {
        await loaded.document.destroy()
        return
      }

      cleanupPreview()
      previewDocumentRef.current = loaded.document
      setOutputs([])
      setEditorExpanded(false)
      setSource({ file, bytes, pageCount: loaded.pageCount })
      const initialEnd = Math.min(loaded.pageCount, 3)
      setRangeSpec(`1-${initialEnd}`)
      dispatchEdit({ type: 'initialize', pageCount: loaded.pageCount })
      setBusy('idle')
    } catch (loadError) {
      if (generation === generationRef.current.split) {
        setBusy('idle')
        setError(getErrorMessage(loadError))
      }
    }
  }, [busy, cleanupPreview, source, editState.past.length, outputs.length, setError])

  const openSplitFilePicker = useCallback(() => {
    if (!inputRef.current || busy !== 'idle') return
    inputRef.current.value = ''
    inputRef.current.click()
  }, [busy])

  const processMergeFiles = useCallback(async (fileList?: FileList | File[]) => {
    const files = Array.from(fileList ?? [])
    if (files.length === 0 || busy !== 'idle') return
    setErrors(current => ({ ...current, merge: '' }))
    setBusy('loading')
    const generation = generationRef.current.merge
    const failures: string[] = []
    const nextSources: MergeSourcePdf[] = []
    for (const file of files) {
      try {
        if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) throw new Error('不是 PDF 文件')
        if (file.size === 0) throw new Error('文件为空')
        const bytes = new Uint8Array(await file.arrayBuffer())
        const loaded = await loadPdfForPreview(bytes)
        if (generation !== generationRef.current.merge) { await loaded.document.destroy(); return }
        const id = crypto.randomUUID()
        mergeDocumentsRef.current.set(id, loaded.document)
        nextSources.push({ id, file, name: file.name, bytes, pageCount: loaded.pageCount })
      } catch (loadError) {
        failures.push(`${file.name}：${getErrorMessage(loadError)}`)
      }
    }
    if (generation !== generationRef.current.merge) return
    if (nextSources.length) {
      setMergeSources(current => [...current, ...nextSources])
      setMergeSelectedPages(current => [...current, ...nextSources.flatMap(createMergePages)])
      setMergeOutputs([])
    }
    setErrors(current => ({ ...current, merge: failures.join('；') }))
    setBusy('idle')
    if (mergeInputRef.current) mergeInputRef.current.value = ''
  }, [busy])

  const removeMergeSource = useCallback((sourceId: string) => {
    if (busy !== 'idle' || !window.confirm('移除此来源文件及其待合并页面？分割区不受影响。')) return
    const document = mergeDocumentsRef.current.get(sourceId)
    if (document) void document.destroy()
    mergeDocumentsRef.current.delete(sourceId)
    thumbnailQueueRef.current = thumbnailQueueRef.current.filter(page => page.sourceId !== sourceId)
    for (const id of thumbnailRequestedKeysRef.current.keys()) {
      if (id.startsWith(`${sourceId}-`)) thumbnailRequestedKeysRef.current.delete(id)
    }
    setMergeSources((current) => current.filter((item) => item.id !== sourceId))
    setMergeSelectedPages((current) => current.filter((page) => page.sourceId !== sourceId))
    setMergeOutputs([])
    setThumbnails((current) => {
      const next = { ...current }
      Object.keys(next).forEach((id) => {
        if (id.startsWith(`${sourceId}-`)) delete next[id]
      })
      return next
    })
    Array.from(thumbnailUrlsRef.current.entries()).forEach(([id, url]) => {
      if (!id.startsWith(`${sourceId}-`)) return
      URL.revokeObjectURL(url)
      thumbnailUrlsRef.current.delete(id)
      thumbnailKeysRef.current.delete(id)
      thumbnailRequestedKeysRef.current.delete(id)
    })
  }, [busy])

  const clearMergeWorkspace = useCallback(() => {
    if (busy !== 'idle' || !window.confirm('清空合并区的全部文件、页面顺序及生成结果？分割区不受影响。')) return
    cleanupPreview('merge')
    setMergeSources([])
    setMergeSelectedPages([])
    setMergeOutputs([])
    setPageOrderEdited(false)
    setErrors(current => ({ ...current, merge: '' }))
    if (mergeInputRef.current) mergeInputRef.current.value = ''
  }, [busy, cleanupPreview])

  const moveMergeSource = (sourceId: string, direction: -1 | 1) => {
    if (busy !== 'idle' || pageOrderEdited) return
    const index = mergeSources.findIndex(source => source.id === sourceId)
    if (index + direction < 0 || index + direction >= mergeSources.length) return
    const next = [...mergeSources]
    ;[next[index], next[index + direction]] = [next[index + direction], next[index]]
    setMergeSources(next)
    setMergeSelectedPages(current => orderPagesBySources(current, next.map(source => source.id)))
    setMergeOutputs([])
  }

  const handleToggleMergePage = useCallback((page: MergePage) => {
    if (busy !== 'idle') return
    setPageOrderEdited(true)
    setMergeSelectedPages((current) => {
      const exists = current.some((item) => item.id === page.id)
      return exists ? current.filter((item) => item.id !== page.id) : [...current, page]
    })
    setMergeOutputs([])
  }, [busy])

  const moveMergePage = useCallback((activeId: string, overId: string) => {
    if (busy !== 'idle') return
    setPageOrderEdited(true)
    setMergeSelectedPages((current) => {
      const from = current.findIndex((page) => page.id === activeId)
      const to = current.findIndex((page) => page.id === overId)
      if (from < 0 || to < 0 || from === to) return current
      const next = [...current]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
    setMergeOutputs([])
  }, [busy])

  const moveMergePageTo = useCallback((id: string, position: number) => {
    if (busy !== 'idle') return
    setPageOrderEdited(true)
    setMergeSelectedPages((current) => {
      const from = current.findIndex((page) => page.id === id)
      const to = Math.max(0, Math.min(current.length - 1, position - 1))
      if (from < 0 || from === to) return current
      const next = [...current]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
    setMergeOutputs([])
  }, [busy])

  const planResult = useMemo(() => {
    if (!source) return { plan: [], error: '' }
    try {
      return {
        plan: createOutputJobs(mode, editState.present.pages, source.file.name, {
          pagesPerFile: Number(pagesPerFile),
          rangeSpec,
          selectionOutputMode,
        }),
        error: '',
      }
    } catch (planError) {
      return { plan: [], error: getErrorMessage(planError) }
    }
  }, [editState.present.pages, mode, pagesPerFile, rangeSpec, selectionOutputMode, source])

  useEffect(() => {
    setActivePlanJobIndex(null)
  }, [editState.present.pages, mode, pagesPerFile, rangeSpec, selectionOutputMode, source])

  const visibleSplitPages = useMemo(() => {
    if (activePlanJobIndex === null) return editState.present.pages
    return planResult.plan[activePlanJobIndex]?.pages ?? editState.present.pages
  }, [activePlanJobIndex, editState.present.pages, planResult.plan])

  const splitPagePositions = useMemo(
    () => Object.fromEntries(editState.present.pages.map((page, index) => [page.id, index + 1])),
    [editState.present.pages],
  )

  const chunkSize = Number(pagesPerFile)
  const splitSignature = JSON.stringify([mode, pagesPerFile, rangeSpec, selectionOutputMode, editState.present.pages])
  const outputStale = outputs.length > 0 && outputSnapshot?.signature !== splitSignature

  const handleSplit = async () => {
    if (!source || busy !== 'idle') return
    if (planResult.error || planResult.plan.length === 0) {
      if (mode === 'fixed') pagesPerFileRef.current?.focus()
      if (mode === 'custom') rangeInputRef.current?.focus()
      return
    }
    setError('')
    setMobileSplitSettingsOpen(false)
    setBusy('splitting')
    setProgress({ current: 0, total: planResult.plan.length })

    try {
      closePagePreview()
      const task = processPdfJobsInWorker(source.bytes, planResult.plan, (current, total) => setProgress({ current, total }))
      processingCancelRef.current = task.cancel
      const result = await task.promise
      processingCancelRef.current = null
      pendingResultScrollRef.current = 'split'
      setOutputs(result)
      setOutputSnapshot({ signature: splitSignature, mode, chunkSize })
      const modeSummary = mode === 'fixed'
        ? `每 ${pagesPerFile} 页一份`
        : mode === 'each'
          ? '逐页分割'
          : `自定义：${rangeSpec}`
      setHistoryEntries(appendHistory({
        sourceName: source.file.name,
        sourceSize: source.file.size,
        pageCount: editState.present.pages.length,
        mode,
        modeSummary,
        outputCount: result.length,
        outputBytes: result.reduce((total, output) => total + output.bytes.byteLength, 0),
      }))
    } catch (splitError) {
        setError(getErrorMessage(splitError))
    } finally {
      processingCancelRef.current = null
      setBusy('idle')
    }
  }

  const handleExportEdited = async () => {
    if (!source || busy !== 'idle' || editState.present.pages.length === 0) return
    setMobileSplitSettingsOpen(false)
    setBusy('splitting')
    setProgress({ current: 0, total: 1 })
    setError('')
    closePagePreview()
    try {
      const task = processPdfJobsInWorker(source.bytes, [createEditedExportJob(editState.present.pages, source.file.name)], (current, total) => setProgress({ current, total }))
      processingCancelRef.current = task.cancel
      const [output] = await task.promise
      processingCancelRef.current = null
      pendingResultScrollRef.current = 'split'
      setOutputs([output])
      setOutputSnapshot({ signature: splitSignature, mode: 'each', chunkSize: 1 })
      setCopyNotice('编辑后的完整 PDF 已生成')
    } catch (exportError) {
      setError(getErrorMessage(exportError))
    } finally {
      processingCancelRef.current = null
      setBusy('idle')
      setProgress({ current: 0, total: 0 })
    }
  }

  const handleMergeSelected = async () => {
    if (mergeSources.length === 0 || mergeSelectedPages.length === 0 || busy !== 'idle') return
    setMobileMergeOrderOpen(false)
    setBusy('merging')
    setProgress({ current: 0, total: mergeSelectedPages.length })
    setError('')
    setMergeOutputs([])
    closePagePreview()
    try {
      const task = processMergeJobInWorker(
        mergeSources.map(({ id, name, bytes }) => ({ id, name, bytes })),
        { name: 'merged_selected.pdf', pages: mergeSelectedPages },
        (current, total) => setProgress({ current, total }),
      )
      processingCancelRef.current = task.cancel
      const result = await task.promise
      processingCancelRef.current = null
      pendingResultScrollRef.current = 'merge'
      setMergeOutputs(result)
      setHistoryEntries(appendHistory({
        sourceName: `${mergeSources.length} 个 PDF`,
        sourceSize: mergeSources.reduce((total, item) => total + item.file.size, 0),
        pageCount: mergeSelectedPages.length,
        mode: 'merge',
        modeSummary: `多 PDF 合并：${mergeSelectedPages.length} 页`,
        outputCount: 1,
        outputBytes: result[0]?.bytes.byteLength ?? 0,
      }))
    } catch (mergeError) {
      setError(getErrorMessage(mergeError))
    } finally {
      processingCancelRef.current = null
      setBusy('idle')
    }
  }

  const continueImages = (destination: ImageDestination, files: File[]) => {
    if (!files.length || busy !== 'idle' || stitchBusy || pdfImageBusy || convertBusy) return
    setImageIntakes(current => ({ ...current, [destination]: { id: crypto.randomUUID(), files } }))
    setImageWorkspace(destination === 'stitch')
    setImageTool(destination === 'stitch' ? null : destination)
    setMobileSourceId(null); setMobileSplitSettingsOpen(false); setMobileMergeOrderOpen(false); closePagePreview()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const consumeImages = useCallback((destination: ImageDestination, id: string) => {
    setImageIntakes(current => {
      if (current[destination]?.id !== id) return current
      const next = { ...current }; delete next[destination]; return next
    })
  }, [])
  const consumeStitch = useCallback((id: string) => consumeImages('stitch', id), [consumeImages])
  const consumePdfImages = useCallback((id: string) => consumeImages('image-pdf', id), [consumeImages])
  const consumeConvert = useCallback((id: string) => consumeImages('image-convert', id), [consumeImages])
  const continuePdfMerge = async (files: File[]) => {
    if (busy !== 'idle' || stitchBusy || pdfImageBusy || convertBusy) return
    setImageWorkspace(false); setImageTool(null); setWorkspaceMode('merge')
    closePagePreview(); setMobileSourceId(null); setMobileSplitSettingsOpen(false); setMobileMergeOrderOpen(false)
    await processMergeFiles(files)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const continueOutputs = async (selectedOutputs: SplitOutput[], destination: ImageDestination) => {
    if (busy !== 'idle' || stitchBusy || pdfImageBusy || convertBusy) return
    setBusy('zipping'); setError(''); closePagePreview()
    try {
      const pages = selectedOutputs.reduce((sum, output) => sum + output.pageCount, 0)
      if (pages > 100) throw new Error('一次最多接续 100 页，请先分割或减少页面')
      const files: File[] = []
      let bytes = 0
      for (const [index, output] of selectedOutputs.entries()) {
        const rendered = await renderOutputImages(output, 'png', (current, total) => setImageProgress({ current, total }), { maxBytes: 120 * 1024 * 1024 - bytes })
        for (const file of rendered) {
          bytes += file.blob.size
          files.push(new File([file.blob], `${index + 1}-${file.name.replaceAll('/', '-')}`, { type: file.blob.type }))
        }
      }
      setImageIntakes(current => ({ ...current, [destination]: { id: crypto.randomUUID(), files } }))
      setImageWorkspace(destination === 'stitch'); setImageTool(destination === 'stitch' ? null : destination)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (error) { setError(getErrorMessage(error)) }
    finally { setBusy('idle'); setImageProgress({ current: 0, total: 0 }) }
  }

  const handleDownloadOutput = async (output: SplitOutput) => {
    if (busy !== 'idle') return
    if (exportFormat === 'pdf') {
      downloadPdf(output)
      return
    }

    setBusy('zipping')
    setZipProgress(0)
    setImageProgress({ current: 0, total: output.pageCount })
    setError('')
    closePagePreview()
    try {
      const imageFiles = await renderOutputImages(output, exportFormat, (current, total) => {
        setImageProgress({ current, total })
      })
      if (imageFiles.length === 1) {
        triggerDownload(imageFiles[0].blob, imageFiles[0].name)
      } else {
        const zip = await createFilesZip(
          imageFiles.map((file) => ({ name: file.name, data: file.blob })),
          setZipProgress,
        )
        triggerDownload(zip, `${output.name.replace(/\.pdf$/i, '')}_${getImageExportLabel(exportFormat).toLowerCase()}.zip`)
      }
    } catch (downloadError) {
      setError(getErrorMessage(downloadError))
    } finally {
      setBusy('idle')
      setZipProgress(0)
      setImageProgress({ current: 0, total: 0 })
    }
  }

  const handleDownloadAll = async () => {
    const activeOutputs = workspaceMode === 'merge' ? mergeOutputs : outputs
    if (activeOutputs.length === 0 || busy !== 'idle') return
    if (shouldDownloadOutputDirectly(activeOutputs.length)) {
      await handleDownloadOutput(activeOutputs[0])
      return
    }
    setBusy('zipping')
    setZipProgress(0)
    setImageProgress({
      current: 0,
      total: exportFormat === 'pdf' ? 0 : activeOutputs.reduce((total, output) => total + output.pageCount, 0),
    })
    setError('')
    closePagePreview()
    try {
      const zip = exportFormat === 'pdf'
        ? await createZip(activeOutputs, setZipProgress)
        : await createFilesZip(
          (await activeOutputs.reduce<Promise<{ files: Array<{ name: string; data: Blob }>; completedPages: number }>>(async (promise, output) => {
            const accumulator = await promise
            const previousCount = accumulator.completedPages
            const rendered = await renderOutputImages(output, exportFormat, (current) => {
              setImageProgress((latest) => ({ ...latest, current: previousCount + current }))
            })
            accumulator.files.push(...rendered.map((file) => ({ name: file.name, data: file.blob })))
            return { files: accumulator.files, completedPages: previousCount + output.pageCount }
          }, Promise.resolve({ files: [], completedPages: 0 }))).files,
          setZipProgress,
        )
      const zipName = workspaceMode === 'merge'
        ? `merged_selected_${exportFormat === 'pdf' ? 'pdf' : getImageExportLabel(exportFormat).toLowerCase()}.zip`
        : `${getPdfBaseName(source?.file.name ?? 'PDF')}_split_${exportFormat === 'pdf' ? 'pdf' : getImageExportLabel(exportFormat).toLowerCase()}.zip`
      triggerDownload(zip, zipName)
    } catch (zipError) {
      setError(getErrorMessage(zipError))
    } finally {
      setBusy('idle')
      setZipProgress(0)
      setImageProgress({ current: 0, total: 0 })
    }
  }

  const handleInstall = async () => {
    if (installPrompt) {
      await installPrompt.prompt()
      await installPrompt.userChoice
      setInstallPrompt(null)
    } else {
      setShowInstallHelp(true)
    }
  }

  const handleCopyOutput = async (output: SplitOutput) => {
    const result = await copyPdfToClipboard(output)
    setCopyNotice(result === 'copied-file'
      ? 'PDF 已复制到剪贴板'
      : '无法复制 PDF。可在更多操作中选择“复制文件名”，或下载 PDF。')
    setCopyNameOutput(result === 'copied-file' ? null : output)
  }

  const handleShareOutput = async (output: SplitOutput) => {
    const result = await sharePdf(output)
    if (result === 'shared' || result === 'cancelled') return
    setCopyNotice(result === 'unsupported'
      ? '当前浏览器不支持文件分享，请使用下载'
      : '分享失败，请使用下载后再分享')
  }

  const openOutputPreview = (output: SplitOutput) => {
    const pages = output.pages ?? editState.present.pages.slice(output.range.start - 1, output.range.end)
    setPreviewContext({ pages, index: 0, label: output.name, mode: workspaceMode })
  }

  const movePreview = (direction: -1 | 1) => {
    setPreviewContext((current) => current && ({
      ...current,
      index: Math.max(0, Math.min(current.pages.length - 1, current.index + direction)),
    }))
  }

  const outputSelectedIds = useMemo(() => {
    try { return rangesToSelectedIds(parseRangeSpec(rangeSpec, editState.present.pages.length), editState.present.pages) }
    catch { return [] }
  }, [rangeSpec, editState.present.pages])
  const visibleSelectionIds = editorExpanded ? editState.present.selectedIds : mode === 'custom' ? outputSelectedIds : []

  const handleTogglePage = (id: string) => {
    if (busy !== 'idle' || (!editorExpanded && mode !== 'custom')) return
    const selected = new Set(visibleSelectionIds)
    if (selected.has(id)) selected.delete(id)
    else selected.add(id)
    const ids = editState.present.pages.filter(page => selected.has(page.id)).map(page => page.id)
    if (editorExpanded) dispatchEdit({ type: 'set-selection', ids })
    else { setRangeSpec(selectedIdsToRangeSpec(ids, editState.present.pages)) }
  }

  const handleToggleAllPages = () => {
    if (busy !== 'idle') return
    const ids = visibleSelectionIds.length === editState.present.pages.length ? [] : editState.present.pages.map(page => page.id)
    if (editorExpanded) dispatchEdit({ type: 'set-selection', ids })
    else { setRangeSpec(selectedIdsToRangeSpec(ids, editState.present.pages)) }
  }

  const handleRangeChange = (value: string) => { setRangeSpec(value) }

  const applyPageEdit = (action: Parameters<typeof dispatchEdit>[0]) => {
    if (busy !== 'idle') return
    if (action.type === 'delete-selected' && editState.present.selectedIds.length >= editState.present.pages.length) {
      setCopyNotice('PDF 至少需要保留一页')
      return
    }
    if (action.type === 'delete-selected') {
      editState.present.selectedIds.forEach((id) => {
        const url = thumbnailUrlsRef.current.get(id)
        if (url) URL.revokeObjectURL(url)
        thumbnailUrlsRef.current.delete(id)
        thumbnailKeysRef.current.delete(id)
        thumbnailRequestedKeysRef.current.delete(id)
      })
      setThumbnails((current) => {
        const next = { ...current }
        editState.present.selectedIds.forEach((id) => delete next[id])
        return next
      })
    }
    dispatchEdit(action)
  }

  const handlePreviewTouchEnd = (clientX: number) => {
    if (touchStartXRef.current === null) return
    const distance = clientX - touchStartXRef.current
    touchStartXRef.current = null
    if (Math.abs(distance) < 48) return
    movePreview(distance > 0 ? -1 : 1)
  }

  const handleClearHistory = () => {
    clearHistory()
    setHistoryEntries([])
    setConfirmClearHistory(false)
  }

  const previewPageSelected = previewPage ? (
    previewContext?.mode === 'merge'
      ? mergeSelectedPages.some((page) => page.id === previewPage.id)
      : visibleSelectionIds.includes(previewPage.id)
  ) : false
  const isBusy = busy !== 'idle'
  const activeOutputs = workspaceMode === 'merge' ? mergeOutputs : outputs
  const splitButtonLabel = busy === 'splitting'
    ? `正在生成 ${progress.current}/${progress.total}`
    : `${outputs.length ? '重新生成' : '开始分割'} · ${planResult.plan.length || 0} 份`
  const mergeButtonLabel = busy === 'merging'
    ? `正在合并 ${progress.current}/${progress.total}`
    : `生成合并 PDF · ${mergeSelectedPages.length} 页`
  const activeOutputPageCount = activeOutputs.reduce((total, output) => total + output.pageCount, 0)
  const resultFormatLabel = exportFormat === 'pdf' ? 'PDF' : getImageExportLabel(exportFormat)
  const downloadAllLabel = busy === 'zipping'
    ? imageProgress.total > 0 && imageProgress.current < imageProgress.total
      ? `正在生成图片 ${imageProgress.current}/${imageProgress.total}`
      : `正在打包 ${Math.round(zipProgress)}%`
    : getBulkDownloadLabel(exportFormat, activeOutputs.length, activeOutputPageCount)

  return (
    <div className={ui.appShell}>
      <a className="skip-link" href="#workspace">跳到工作区</a>
      <header className={ui.topbar} data-app-content>
        <div className={ui.brand}>
          <span className={ui.brandMark} aria-hidden="true"><Scissors size={19} /></span>
          <span>PDF Flow</span>
        </div>
        <nav className="site-nav" aria-label="工作区">
          {workspaceOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={isBusy || stitchBusy || pdfImageBusy || convertBusy}
              className={cx(
                'site-nav-link',
                !auxiliaryActive && workspaceMode === option.value && 'is-active',
              )}
              onClick={() => {
                setImageWorkspace(false)
                setImageTool(null)
                setWorkspaceMode(option.value)
                setMobileSourceId(null)
                setMobileSplitSettingsOpen(false)
                setMobileMergeOrderOpen(false)
                closePagePreview()
              }}
              aria-pressed={!auxiliaryActive && workspaceMode === option.value}
              title={option.description}
            >
              {option.value === 'split' ? <Scissors size={16} /> : <Layers3 size={16} />}
              <span>{option.value === 'split' ? '分割' : '合并'}</span>
            </button>
          ))}
          <button type="button" disabled={isBusy || stitchBusy || pdfImageBusy || convertBusy} className={cx('site-nav-link', imageWorkspace && 'is-active')} aria-pressed={imageWorkspace} title="把多张图片拼成一张图" onClick={() => {
            setImageWorkspace(true)
            setImageTool(null)
            setMobileSourceId(null)
            setMobileSplitSettingsOpen(false)
            setMobileMergeOrderOpen(false)
            closePagePreview()
          }}><FileImage size={16} /><span>图片拼接</span></button>
          {([{ value: 'image-pdf', label: '图片转 PDF' }, { value: 'image-convert', label: '图片压缩' }] as const).map(option => <button type="button" key={option.value} disabled={isBusy || stitchBusy || pdfImageBusy || convertBusy} className={cx('site-nav-link', imageTool === option.value && 'is-active')} aria-pressed={imageTool === option.value} onClick={() => {
            setImageWorkspace(false); setImageTool(option.value)
            setMobileSourceId(null); setMobileSplitSettingsOpen(false); setMobileMergeOrderOpen(false); closePagePreview()
          }}><FileImage size={16} /><span>{option.label}</span></button>)}
        </nav>
        <div className={ui.topbarActions}>
          {!online && <span className={cx(ui.statusChip, 'border-amber-700/10 bg-amber-soft text-amber-800')}><WifiOff size={14} /> 离线可用</span>}
          <button
            className={ui.topButton}
            type="button"
            onClick={() => { setShowHistory(true); setConfirmClearHistory(false) }}
            aria-label={`历史记录，${historyEntries.length} 条`}
            title="历史记录"
          >
            <HistoryIcon size={16} />
            <span>历史</span>
            {historyEntries.length > 0 && (
              <b className="max-[540px]:hidden grid min-w-[18px] place-items-center rounded-md bg-brand-soft px-1.5 py-0.5 text-[10px] font-semibold text-brand">
                {historyEntries.length}
              </b>
            )}
          </button>
          <details className="group relative">
            <summary className={cx(ui.topButton, 'cursor-pointer list-none [&::-webkit-details-marker]:hidden')} aria-label="更多选项" title="更多选项">
              <MoreHorizontal size={18} />
            </summary>
            <div className="absolute top-12 right-0 z-50 w-48 rounded-[14px] border border-black/8 bg-white p-2 shadow-raised">
              <p className="flex min-h-10 items-center gap-2 rounded-[10px] px-3 text-xs font-semibold text-success"><ShieldCheck size={15} /> 本地处理，不上传</p>
              <button
                className="flex min-h-11 w-full items-center gap-2 rounded-[10px] px-3 text-left text-sm text-ink transition-[transform,background-color,color] duration-150 hover:bg-brand-soft hover:text-brand active:scale-[.96]"
                type="button"
                onClick={(event) => {
                  handleInstall()
                  event.currentTarget.closest('details')?.removeAttribute('open')
                }}
              >
                <Download size={16} /> 安装到设备
              </button>
            </div>
          </details>
        </div>
      </header>

      <main id="workspace" tabIndex={-1} className={cx(ui.workspace, 'website-main', !auxiliaryActive && ((workspaceMode === 'split' && source) || (workspaceMode === 'merge' && mergeSources.length > 0)) && 'max-[900px]:pb-28')} data-app-content>
        <div hidden={auxiliaryActive}>
        <section className={cx('site-intro', ((workspaceMode === 'split' && source) || (workspaceMode === 'merge' && mergeSources.length > 0)) && 'site-intro-compact')} aria-labelledby="workspace-heading">
          <h1 id="workspace-heading">{workspaceMode === 'split' ? '分割 PDF' : '合并 PDF'}</h1>
          <p className="site-intro-description">{workspaceMode === 'split' ? '预览每一页，按页数或范围拆分文档。' : '从多份文档中选页，按需要的顺序合为一份。'}</p>
        </section>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            void processFile(file)
          }}
          className="pointer-events-none absolute size-px opacity-0"
          aria-label="选择 PDF 文件"
        />
        {workspaceMode === 'split' && (!source ? (
          <PdfUploadArea loading={busy === 'loading'} disabled={isBusy} buttonClassName={ui.primaryButton} onChoose={openSplitFilePicker} onFiles={(files) => { void processFile(files[0]) }} />
        ) : (
          <>
            <div className="split-workspace grid grid-cols-[minmax(0,1fr)_320px] items-start gap-6 max-[1239px]:grid-cols-[minmax(0,1fr)_300px] max-[900px]:grid-cols-1">
              <aside className={cx(ui.glassPanel, 'source-summary col-span-2 flex min-w-0 flex-wrap items-center gap-4 p-4.5 max-[900px]:col-span-1')} aria-label="当前文件">
                <div className="flex min-w-0 flex-1 items-center gap-3 max-[540px]:basis-full">
                  <span className="grid size-11 shrink-0 place-items-center rounded-[13px] bg-brand-soft text-brand" aria-hidden="true"><FileCheck2 size={22} /></span>
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate text-sm" title={source.file.name}>{source.file.name}</strong>
                    <span className="mt-1 block text-xs leading-relaxed text-muted">当前 {editState.present.pages.length} 页{editState.present.pages.length !== source.pageCount ? ` · 原 ${source.pageCount} 页` : ''} · {formatFileSize(source.file.size)}</span>
                  </div>
                </div>
                <div className="flex shrink-0 gap-2 max-[540px]:ml-auto">
                  <button className={ui.secondaryButton} type="button" onClick={openSplitFilePicker} disabled={isBusy} title="替换当前 PDF"><RefreshCw size={16} /> 替换</button>
                  <button className={cx(ui.secondaryButton, 'hover:border-danger/20 hover:bg-danger-soft hover:text-danger')} type="button" onClick={clearAll} disabled={isBusy} title="移除当前 PDF"><Trash2 size={16} /> 移除</button>
                </div>
                {(source.pageCount > 500 || source.file.size > 100 * 1024 * 1024) && (
                  <div className="mt-4 flex items-start gap-2 rounded-[12px] border border-amber-500/20 bg-amber-50/80 px-3 py-2.5 text-xs leading-relaxed text-amber-800 max-[1239px]:basis-full">
                    <Info className="mt-px shrink-0" size={16} /> 文件较大，将按可见区域生成缩略图。
                  </div>
                )}
              </aside>

              <section
                className={cx(
                  ui.glassPanel,
                  'split-settings order-3 sticky top-24 animate-surface-enter px-5 py-5.5 max-[1239px]:order-2 max-[900px]:fixed max-[900px]:inset-x-3 max-[900px]:bottom-[calc(78px+env(safe-area-inset-bottom))] max-[900px]:top-auto max-[900px]:z-[70] max-[900px]:max-h-[min(76vh,620px)] max-[900px]:overflow-y-auto max-[540px]:inset-x-0 max-[540px]:bottom-0 max-[540px]:max-h-[86vh] max-[540px]:rounded-b-none max-[540px]:px-4.5 max-[540px]:py-5',
                  !mobileSplitSettingsOpen && 'max-[900px]:hidden',
                )}
                ref={splitSettingsRef}
                role={narrowLayout && mobileSplitSettingsOpen ? "dialog" : undefined}
                aria-modal={narrowLayout && mobileSplitSettingsOpen ? true : undefined}
                tabIndex={-1}
                aria-labelledby="split-settings-title"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className={cx(ui.sectionHeading, 'flex-1 basis-[130px]')}>
                    <span className={ui.stepNumber}><Settings2 size={17} /></span>
                    <h2 className="text-[17px] leading-tight font-semibold" id="split-settings-title">分割方式</h2>
                  </div>
                  <button className="hidden size-11 place-items-center rounded-[11px] border border-black/8 bg-white text-muted active:scale-[.96] max-[900px]:grid" type="button" onClick={() => setMobileSplitSettingsOpen(false)} aria-label="关闭分割设置">
                    <X size={18} />
                  </button>
                </div>

                <div className="mt-6 grid grid-cols-3 gap-1 rounded-[10px] bg-slate-100 p-1" role="group" aria-label="分割方式">
                  {modeOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={mode === option.value}
                      className={cx('min-h-10 min-w-0 rounded-lg border px-2 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 disabled:text-control-muted', mode === option.value ? 'border-line bg-white text-brand' : 'border-transparent text-muted hover:text-ink')}
                      onClick={() => {
                        setMode(option.value)
                        setError('')

                      }}
                      disabled={isBusy}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>

                <div className="min-h-[120px] pt-6">
                  {mode === 'fixed' && (
                    <label className="flex flex-col gap-2 text-[13px] font-semibold text-ink">
                      <span>每份页数</span>
                      <div className="flex items-center gap-2.5">
                        <input
                          ref={pagesPerFileRef}
                          className="h-11 w-[98px] rounded-lg border border-line bg-white px-3 text-base font-semibold text-ink transition-shadow focus:border-brand focus:outline-none focus:ring-3 focus:ring-brand/15"
                          type="number"
                          min="1"
                          max={editState.present.pages.length}
                          inputMode="numeric"
                          value={pagesPerFile}
                          onChange={(event) => { setPagesPerFile(event.target.value) }}
                          disabled={isBusy}
                          aria-invalid={Boolean(planResult.error) || undefined}
                          aria-describedby={planResult.error ? 'split-plan-error' : undefined}
                        />
                        <span className="text-[13px] font-medium text-muted">页 / 份</span>
                      </div>
                    </label>
                  )}
                  {mode === 'each' && (
                    <div className="flex min-h-[70px] items-center gap-3">
                      <span className="grid size-[34px] place-items-center rounded-lg bg-success-soft text-success"><Check size={18} /></span>
                      <strong className="text-sm">预计 {editState.present.pages.length} 份</strong>
                    </div>
                  )}
                  {mode === 'custom' && (
                    <label className="flex flex-col gap-2 text-[13px] font-semibold text-ink">
                      <span>页码范围</span>
                      <input
                        ref={rangeInputRef}
                        className="h-11 w-full rounded-lg border border-line bg-white px-3 text-ink transition-shadow focus:border-brand focus:outline-none focus:ring-3 focus:ring-brand/15"
                        type="text"
                        inputMode="text"
                        value={rangeSpec}
                        placeholder="例如：1-3,5,8-10"
                        onChange={(event) => handleRangeChange(event.target.value)}
                        disabled={isBusy}
                        aria-invalid={Boolean(planResult.error) || undefined}
                        aria-describedby={planResult.error ? 'split-plan-error' : undefined}
                      />
                      <span className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1" role="group" aria-label="自定义页面输出方式">
                        <button type="button" className={cx('min-h-9 rounded-md px-2 text-xs font-semibold text-muted', selectionOutputMode === 'segments' && 'bg-white text-ink shadow-sm')} disabled={isBusy} aria-pressed={selectionOutputMode === 'segments'} onClick={() => { setSelectionOutputMode('segments') }}>按范围分别生成</button>
                        <button type="button" className={cx('min-h-9 rounded-md px-2 text-xs font-semibold text-muted', selectionOutputMode === 'merged' && 'bg-white text-ink shadow-sm')} disabled={isBusy} aria-pressed={selectionOutputMode === 'merged'} onClick={() => { setSelectionOutputMode('merged') }}>合并为一份</button>
                      </span>
                      <span className="text-xs font-normal leading-relaxed text-muted">{selectionOutputMode === 'segments' ? '例如 1-3,5 生成两份，保留输入顺序与重叠页。' : '按当前文档顺序，将所选页面合并为一份。'} 页码以当前文档为准。</span>
                    </label>
                  )}
                </div>

                {planResult.error && <p className="mb-3.5 flex items-start gap-2 text-xs leading-relaxed text-danger" id="split-plan-error" role="alert"><Info className="mt-px shrink-0" size={16} /> {planResult.error}</p>}

                <p className="my-3 text-sm text-muted" aria-live="polite">{planResult.error ? '请修正页码范围或分割设置后生成' : mode === 'custom' ? `输出所选 ${outputSelectedIds.length} 页，生成 ${planResult.plan.length} 份` : `处理全部 ${editState.present.pages.length} 页，生成 ${planResult.plan.length} 份`}</p>
                <button
                  className={cx(ui.primaryButton, 'w-full')}
                  type="button"
                  onClick={handleSplit}
                  disabled={isBusy || Boolean(planResult.error) || planResult.plan.length === 0}
                >
                  {busy === 'splitting' ? <RefreshCw className="animate-spin" size={18} /> : <Scissors size={18} />}
                  {splitButtonLabel}
                </button>
                {busy === 'splitting' && (
                  <div className="mt-3 h-1 overflow-hidden rounded-sm bg-slate-200" aria-label="分割进度">
                    <span className="block h-full bg-brand transition-[width] duration-200" style={{ width: `${progress.total ? (progress.current / progress.total) * 100 : 0}%` }} />
                  </div>
                )}
              </section>

              <section className="document-preview order-2 min-w-0 animate-surface-enter rounded-2xl border border-line bg-white p-5.5 max-[1239px]:order-1 max-[900px]:order-2 max-[540px]:p-4" aria-labelledby="preview-title">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className={cx(ui.sectionHeading, 'flex-1 basis-[130px]')}>
                    <span className="section-heading-symbol grid size-[34px] shrink-0 place-items-center rounded-[11px] bg-brand-soft text-brand"><Layers3 size={17} /></span>
                    <div>
                      <h2 className="text-[17px] leading-tight font-semibold" id="preview-title">页面预览</h2>
                      <p className="mt-1 text-xs text-muted" aria-live="polite">
                        {activePlanJobIndex === null
                          ? `${editState.present.pages.length} 页`
                          : `显示 ${visibleSplitPages.length} / ${editState.present.pages.length} 页`}
                        {editorExpanded ? ` · 编辑已选 ${visibleSelectionIds.length} 页` : mode === 'custom' ? ` · 输出所选 ${visibleSelectionIds.length} 页` : ' · 输出全部页面'}
                      </p>
                    </div>
                  </div>
                  <button className={cx('tooltip-button relative flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-sm transition-colors max-[359px]:px-2', editorExpanded ? 'border-brand/20 bg-brand-soft text-brand' : 'border-line bg-white text-muted hover:text-brand')} type="button" onClick={() => setEditorExpanded((expanded) => !expanded)} aria-expanded={editorExpanded} disabled={isBusy} aria-label={editorExpanded ? '完成编辑' : '编辑页面'} title={editorExpanded ? '收起编辑' : '编辑页面'}>
                    <Settings2 size={19} /><span>{editorExpanded ? '完成编辑' : '编辑页面'}</span>
                    {editState.past.length > 0 && <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-amber-500 ring-2 ring-white" aria-label="已有页面编辑" />}
                  </button>
                </div>
                <div className="preview-size mt-4 flex flex-wrap items-center gap-2 text-xs text-muted" role="group" aria-label="缩略图大小">
                  <span>缩略图</span>{([['small', '小'], ['medium', '中'], ['large', '大']] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={thumbnailSize === value} onClick={() => setThumbnailSize(value)} className={cx('min-h-10 min-w-10 rounded-lg border px-3 transition-colors', thumbnailSize === value ? 'bg-brand-soft text-brand border-brand' : 'border-line')}>{label}</button>)}
                  {!editorExpanded && mode === 'custom' && <button className={ui.secondaryButton} type="button" onClick={handleToggleAllPages} disabled={isBusy}>{outputSelectedIds.length === editState.present.pages.length ? '取消全选' : '全选输出页面'}</button>}
                </div>
                {editorExpanded && <div className="editor-tools mt-4 flex animate-fade-in flex-wrap items-center gap-1.5 [&>button]:whitespace-nowrap"><span className="mr-1 text-xs font-medium text-purple-700">紫色为编辑选中 · 操作：旋转、删除、撤销、重做</span>
                  <button className="tooltip-button grid size-10 place-items-center rounded-md text-brand hover:bg-brand-soft" type="button" onClick={handleToggleAllPages} disabled={isBusy} aria-label={editState.present.selectedIds.length === editState.present.pages.length ? '取消全选' : '全选页面'} title={editState.present.selectedIds.length === editState.present.pages.length ? '取消全选' : '全选'}><ListChecks size={18} /></button>
                  <button className="tooltip-button grid size-10 place-items-center rounded-md text-muted hover:bg-white hover:text-brand disabled:opacity-35" type="button" onClick={() => applyPageEdit({ type: 'rotate', direction: -1 })} disabled={isBusy || editState.present.selectedIds.length === 0} aria-label="所选页面向左旋转" title="向左旋转"><RotateCcw size={18} /></button>
                  <button className="tooltip-button grid size-10 place-items-center rounded-md text-muted hover:bg-white hover:text-brand disabled:opacity-35" type="button" onClick={() => applyPageEdit({ type: 'rotate', direction: 1 })} disabled={isBusy || editState.present.selectedIds.length === 0} aria-label="所选页面向右旋转" title="向右旋转"><RotateCw size={18} /></button>
                  <button className="tooltip-button inline-flex min-h-10 items-center gap-1.5 px-2 rounded-md text-muted hover:bg-danger-soft hover:text-danger disabled:opacity-35" type="button" onClick={() => applyPageEdit({ type: 'delete-selected' })} disabled={isBusy || editState.present.selectedIds.length === 0} aria-label="删除所选页面" title="删除"><Trash2 size={18} /><span>删除</span></button>
                  <span className="mx-1 h-6 w-px bg-black/10" aria-hidden="true" />
                  <button className="tooltip-button inline-flex min-h-10 items-center gap-1.5 px-2 rounded-md text-muted hover:bg-white hover:text-brand disabled:opacity-35" type="button" onClick={() => applyPageEdit({ type: 'undo' })} disabled={isBusy || editState.past.length === 0} aria-label="撤销页面编辑" title="撤销"><Undo2 size={18} /><span className="max-[540px]:hidden">撤销</span></button>
                  <button className="tooltip-button grid size-10 place-items-center rounded-md text-muted hover:bg-white hover:text-brand disabled:opacity-35" type="button" onClick={() => applyPageEdit({ type: 'redo' })} disabled={isBusy || editState.future.length === 0} aria-label="重做页面编辑" title="重做"><Redo2 size={18} /></button>
                  <span className="mx-1 h-6 w-px bg-black/10" aria-hidden="true" />
                  <button className="tooltip-button inline-flex min-h-10 items-center gap-1.5 px-2 rounded-md text-muted hover:bg-white hover:text-brand disabled:opacity-35" type="button" onClick={() => void handleExportEdited()} disabled={isBusy || editState.present.pages.length === 0} aria-label="导出编辑后的完整 PDF" title="导出完整 PDF"><FileOutput size={18} /><span className="max-[540px]:hidden">导出完整 PDF</span><span className="hidden max-[540px]:inline">导出</span></button>
                  <button className="tooltip-button grid size-10 place-items-center rounded-md text-muted hover:bg-white hover:text-brand disabled:opacity-35" type="button" onClick={() => applyPageEdit({ type: 'restore' })} disabled={isBusy} aria-label="恢复原始页面" title="恢复原始"><ListRestart size={18} /></button>
                </div>}
                {!planResult.error && planResult.plan.length > 0 && (
                  <div className="plan-navigation mt-4 flex gap-2 overflow-x-auto [scrollbar-width:thin]" role="group" aria-label={`按预计生成的 ${planResult.plan.length} 份筛选画布`}>
                    <span className="plan-label">预计分组</span>
                    <button
                      type="button"
                      className={cx(
                        'flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] border px-3 text-xs font-medium transition-[transform,background-color,border-color,color,box-shadow] duration-150 active:scale-[.96]',
                        activePlanJobIndex === null
                          ? 'border-brand bg-brand text-white'
                          : 'border-line bg-white text-muted hover:border-brand/25 hover:text-brand',
                      )}
                      onClick={() => setActivePlanJobIndex(null)}
                      aria-pressed={activePlanJobIndex === null}
                    >
                      全部
                      <span className={activePlanJobIndex === null ? 'text-white/75' : 'text-faint'}>{editState.present.pages.length} 页</span>
                    </button>
                    {planResult.plan.map((job, index) => (
                      <button
                        type="button"
                        className={cx(
                          'flex min-h-10 shrink-0 items-center gap-2 rounded-[10px] border px-3 text-xs transition-[transform,background-color,border-color,color,box-shadow] duration-150 active:scale-[.96]',
                          activePlanJobIndex === index
                            ? 'border-brand bg-brand text-white'
                            : 'border-line bg-white text-muted hover:border-brand/25 hover:text-brand',
                        )}
                        key={`${job.name}-${index}`}
                        onClick={() => setActivePlanJobIndex((current) => current === index ? null : index)}
                        aria-pressed={activePlanJobIndex === index}
                        aria-label={`只显示第 ${index + 1} 份，${job.range ? `第 ${job.range.start} 至 ${job.range.end} 页` : `共 ${job.pages.length} 页`}`}
                      >
                        <b className={cx('text-sm tabular-nums', activePlanJobIndex === index ? 'text-white' : 'text-brand')}>{String(index + 1).padStart(2, '0')}</b>
                        {job.range ? `第 ${job.range.start}${job.range.end !== job.range.start ? `–${job.range.end}` : ''} 页` : `${job.pages.length} 页`}
                      </button>
                    ))}
                  </div>
                )}
                <PageEditorGrid
                  thumbnailSize={thumbnailSize}
                  pages={visibleSplitPages}
                  pagePositions={splitPagePositions}
                  totalPageCount={editState.present.pages.length}
                  viewKey={activePlanJobIndex === null ? 'all' : `plan-${activePlanJobIndex}`}
                  selectedIds={visibleSelectionIds}
                  thumbnails={thumbnails}
                  disabled={isBusy}
                  editing={editorExpanded}
                  showSelection={mode === 'custom' || editorExpanded}
                  onToggle={handleTogglePage}
                  onMove={(activeId, overId) => applyPageEdit({ type: 'move', activeId, overId })}
                  onMoveTo={(id, position) => applyPageEdit({ type: 'move-to', id, position })}
                  onOpen={(id) => {
                    const index = editState.present.pages.findIndex((page) => page.id === id)
                    if (index >= 0) setPreviewContext({ pages: editState.present.pages, index, label: source.file.name, mode: 'split' })
                  }}
                  onRequestThumbnail={requestThumbnail}
                />
              </section>
            </div>
            {mobileSplitSettingsOpen && (
              <button className="fixed inset-0 z-[60] hidden cursor-default bg-slate-950/25 backdrop-blur-[2px] max-[900px]:block" type="button" onClick={() => setMobileSplitSettingsOpen(false)} aria-label="关闭分割设置" />
            )}
            <div className="fixed inset-x-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-50 hidden min-h-[64px] items-center gap-2 rounded-2xl border border-line bg-white p-2 shadow-raised max-[900px]:flex">
              <button className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2 text-left text-sm max-[359px]:gap-1 max-[359px]:px-1 font-semibold text-ink transition-[background-color,color,transform] duration-150 hover:bg-brand-soft active:scale-[.96]" type="button" onClick={() => setMobileSplitSettingsOpen(true)} aria-expanded={mobileSplitSettingsOpen}>
                <Settings2 className="shrink-0 text-brand" size={18} />
                <span className="min-w-0 truncate">{mode === 'fixed' ? `每 ${pagesPerFile || '—'} 页` : mode === 'each' ? '逐页分割' : '选择页/范围'}</span>
                <span className="ml-auto shrink-0 text-xs font-medium text-muted">{planResult.error ? '需调整' : `${planResult.plan.length} 份`}</span>
              </button>
              <button className={cx(ui.primaryButton, 'shrink-0 px-3 max-[359px]:px-2')} type="button" onClick={handleSplit} disabled={isBusy || Boolean(planResult.error)}>
                {busy === 'splitting' ? <RefreshCw className="animate-spin" size={18} /> : <Scissors size={18} />}
                <span className="max-[540px]:hidden">{splitButtonLabel}</span>
                <span className="hidden max-[540px]:inline">{outputs.length ? "重新生成" : "开始分割"}</span>
              </button>
            </div>
          </>
        ))}

        {workspaceMode === 'merge' && (
          <>
            <input
              ref={mergeInputRef}
              type="file"
              multiple
              accept="application/pdf,.pdf"
              onChange={(event) => void processMergeFiles(event.target.files ?? undefined)}
              className="pointer-events-none absolute size-px opacity-0"
              aria-label="选择多个 PDF 文件"
            />
            {mergeSources.length === 0 && <PdfUploadArea multiple loading={busy === 'loading'} disabled={isBusy} buttonClassName={ui.primaryButton} onChoose={() => mergeInputRef.current?.click()} onFiles={(files) => { void processMergeFiles(files) }} />}

            {mergeSources.length > 0 && (
              <>
                <div className="merge-workspace grid grid-cols-[300px_minmax(0,1fr)] items-start gap-8 max-[1100px]:grid-cols-[280px_minmax(0,1fr)] max-[900px]:grid-cols-1">
                <section className="merge-sources min-w-0 animate-surface-enter" aria-labelledby="merge-sources-title">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className={cx(ui.sectionHeading, 'flex-1 basis-[150px]')}>
                      <span className={ui.stepNumber}><Layers3 size={17} /></span>
                      <div>
                        <h2 className="text-[17px] leading-tight font-semibold" id="merge-sources-title">来源文件</h2>
                        <p className="mt-1 text-xs text-muted">{mergeSources.length} 个 PDF · 已选 {mergeSelectedPages.length} 页</p>
                      </div>
                    </div>
                    <button className={ui.secondaryButton} type="button" onClick={() => mergeInputRef.current?.click()} disabled={isBusy} title="继续添加 PDF">
                      <Upload size={16} /> 添加
                    </button>
                  </div>
                  <p className="mt-4 text-xs text-muted">{pageOrderEdited ? '已进入页面排序，最终顺序以右侧清单为准。' : '默认选中全部页面；可先调整文件顺序，再逐页调整。'}</p>
                  <div className="mt-5 flex flex-col gap-4">
                    {mergeSources.map((mergeSource, sourceIndex) => {
                      const pages = createMergePages(mergeSource)
                      const count = mergeSelectedPages.filter(page => page.sourceId === mergeSource.id).length
                      return <section className="source-file min-w-0" key={mergeSource.id} aria-label={mergeSource.name}>
                        <strong className="block truncate text-sm" title={mergeSource.name}>{sourceIndex + 1}. {mergeSource.name}</strong>
                        <p className="mt-1 text-xs text-muted">{mergeSource.pageCount} 页 · 已选 {count} 页 · {formatFileSize(mergeSource.file.size)}</p>
                        <div className="source-file-actions">
                          <button type="button" className={ui.secondaryButton} disabled={isBusy} onClick={() => setMobileSourceId(mergeSource.id)}>选择页面</button>
                          <button type="button" className={ui.quietButton} disabled={isBusy} onClick={() => { setMergeSelectedPages(current => toggleSourcePages(current, pages)); setMergeOutputs([]) }}>{count === pages.length ? '取消全选' : '全选'}</button>
                          <div className="source-file-order">
                            <div className="flex items-center gap-1">
                          <button type="button" className={ui.quietButton} disabled={isBusy || pageOrderEdited || sourceIndex === 0} onClick={() => moveMergeSource(mergeSource.id, -1)} aria-label={`上移文件 ${mergeSource.name}`}>上移</button>
                          <button type="button" className={ui.quietButton} disabled={isBusy || pageOrderEdited || sourceIndex === mergeSources.length - 1} onClick={() => moveMergeSource(mergeSource.id, 1)} aria-label={`下移文件 ${mergeSource.name}`}>下移</button>
                            </div>
                          <button type="button" className={cx(ui.iconButton, 'hover:bg-danger-soft hover:text-danger')} disabled={isBusy} onClick={() => removeMergeSource(mergeSource.id)} aria-label={`移除 ${mergeSource.name}`}><Trash2 size={18} /></button>
                          </div>
                        </div>
                      </section>
                    })}
                  </div>
                </section>

                <section
                  ref={mergeOrderRef}
                  className={cx(
                    ui.glassPanel,
                    'merge-order sticky top-24 min-w-0 scroll-mt-20 animate-surface-enter p-5 max-[900px]:fixed max-[900px]:inset-x-3 max-[900px]:bottom-[calc(78px+env(safe-area-inset-bottom))] max-[900px]:top-auto max-[900px]:z-[70] max-[900px]:max-h-[min(76vh,620px)] max-[900px]:flex max-[900px]:flex-col max-[900px]:h-[76vh] max-[900px]:overflow-hidden max-[540px]:inset-0 max-[540px]:h-dvh max-[540px]:max-h-none max-[540px]:rounded-none max-[540px]:p-4.5',
                    !mobileMergeOrderOpen && 'max-[900px]:!hidden',
                  )}
                  role={narrowLayout && mobileMergeOrderOpen ? "dialog" : undefined}
                  aria-modal={narrowLayout && mobileMergeOrderOpen ? true : undefined}
                  tabIndex={-1}
                  id="merge-order-panel"
                  aria-labelledby="merge-order-title"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className={ui.sectionHeading}>
                      <span className={ui.stepNumber}><ListChecks size={17} /></span>
                      <div>
                        <h2 className="text-[17px] leading-tight font-semibold" id="merge-order-title">合并顺序</h2>
                        <p className="mt-1 text-xs text-muted">拖动排序，或在更多操作中指定位置</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button className={ui.secondaryButton} type="button" onClick={() => { if (!window.confirm('清空待合并页面及其顺序？来源文件仍会保留。')) return; setMergeSelectedPages([]); setMergeOutputs([]); setPageOrderEdited(false) }} disabled={isBusy || mergeSelectedPages.length === 0} title="清空待合并页面">
                        <Trash2 size={16} /> 清空
                      </button>
                      <button className="hidden size-11 place-items-center rounded-[11px] border border-black/8 bg-white text-muted active:scale-[.96] max-[900px]:grid" type="button" onClick={() => setMobileMergeOrderOpen(false)} aria-label="关闭合并顺序面板" data-dialog-initial-focus>
                        <X size={18} />
                      </button>
                    </div>
                  </div>
                  {(!narrowLayout || mobileMergeOrderOpen) && (mergeSelectedPages.length === 0 ? (
                    <div className="mt-5 grid min-h-[240px] place-items-center rounded-[14px] border border-dashed border-brand/20 bg-brand-soft/35 px-6 text-center text-sm text-muted">
                      从来源文件全选或选择页面后，会出现在这里
                    </div>
                  ) : (
                    <PageEditorGrid
                      pages={mergeSelectedPages}
                      selectedIds={mergeSelectedPages.map((page) => page.id)}
                      thumbnails={thumbnails}
                      disabled={isBusy}
                      editing
                      showSelection
                      showSourceLabel
                      thumbnailSize="small"
                      scrollClassName={narrowLayout ? "min-h-0 flex-1" : undefined}
                      onToggle={(id) => {
                        if (isBusy) return
                        setPageOrderEdited(true)
                        setMergeSelectedPages((current) => current.filter((page) => page.id !== id))
                        setMergeOutputs([])
                      }}
                      onMove={moveMergePage}
                      onMoveTo={moveMergePageTo}
                      onOpen={(id) => {
                        const index = mergeSelectedPages.findIndex((page) => page.id === id)
                        if (index >= 0) setPreviewContext({ pages: mergeSelectedPages, index, label: '待合并页面', mode: 'merge' })
                      }}
                      onRequestThumbnail={requestThumbnail}
                    />
                  ))}
                  <button
                    className={cx(ui.primaryButton, 'merge-submit mt-5 w-full')}
                    type="button"
                    onClick={() => void handleMergeSelected()}
                    disabled={isBusy || mergeSelectedPages.length === 0}
                    title="按当前顺序生成一个合并后的 PDF"
                  >
                    {busy === 'merging' ? <RefreshCw className="animate-spin" size={18} /> : <FileOutput size={18} />}
                    {mergeButtonLabel}
                  </button>
                  {busy === 'merging' && (
                    <div className="mt-3 h-1 overflow-hidden rounded-sm bg-slate-200" aria-label="合并进度">
                      <span className="block h-full bg-brand transition-[width] duration-200" style={{ width: `${progress.total ? (progress.current / progress.total) * 100 : 0}%` }} />
                    </div>
                  )}
                  </section>
                </div>
                {mobileMergeOrderOpen && (
                  <button className="fixed inset-0 z-[60] hidden cursor-default bg-slate-950/25 backdrop-blur-[2px] max-[900px]:block" type="button" onClick={() => setMobileMergeOrderOpen(false)} aria-label="关闭合并顺序面板" />
                )}
                <div className="fixed inset-x-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-50 hidden min-h-[64px] items-center gap-2 rounded-2xl border border-line bg-white p-2 shadow-raised max-[900px]:flex">
                  <button className="flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-[10px] px-2 text-left text-sm max-[359px]:gap-1 max-[359px]:px-1 font-semibold text-ink transition-[background-color,color,transform] duration-150 hover:bg-brand-soft active:scale-[.96]" type="button" onClick={() => setMobileMergeOrderOpen(true)} aria-expanded={mobileMergeOrderOpen} aria-controls="merge-order-panel">
                    <ListChecks className="shrink-0 text-brand" size={18} />
                    <span className="min-w-0 truncate">合并顺序</span>
                    <span className="ml-auto shrink-0 text-xs font-medium text-muted">{mergeSelectedPages.length} 页</span>
                  </button>
                  <button className={cx(ui.primaryButton, 'shrink-0 px-3 max-[359px]:px-2')} type="button" onClick={() => void handleMergeSelected()} disabled={isBusy || mergeSelectedPages.length === 0}>
                    {busy === 'merging' ? <RefreshCw className="animate-spin" size={18} /> : <FileOutput size={18} />}
                    <span className="max-[540px]:hidden">{mergeButtonLabel}</span>
                    <span className="hidden max-[540px]:inline">生成 PDF</span>
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {error && <div className="mt-4 flex min-h-12 items-center gap-2.5 rounded-lg border border-danger/20 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger shadow-[0_8px_20px_rgba(196,65,53,.07)]" role="alert"><Info size={18} /><span className="flex-1">{error}</span><button className="grid size-9 place-items-center rounded-md border-0 bg-transparent" type="button" onClick={() => setError('')} aria-label="关闭错误提示"><X size={17} /></button></div>}

        {activeOutputs.length > 0 && (
          <section ref={resultsRef} className={cx(ui.glassPanel, 'site-results mx-auto mt-5 max-w-[1120px] scroll-mt-24 animate-success-morph border-success/15 bg-white p-5.5 max-[540px]:p-4')} aria-labelledby="results-title">
            <div className="flex items-center justify-between gap-6 max-[540px]:flex-col max-[540px]:items-stretch">
              <div className={ui.sectionHeading}>
                <span className="grid size-11 shrink-0 animate-success-pop place-items-center rounded-[14px] bg-success-soft text-success"><Check size={22} /></span>
                <div><h2 className="mb-1 text-[17px] leading-tight font-semibold" id="results-title">{workspaceMode === 'merge' ? '合并完成' : 'PDF 已生成'}</h2>{workspaceMode === "split" && outputStale && <p role="status" className="mt-1 text-xs font-medium text-amber-700">设置或页面已更改，以下为上次结果，请重新生成</p>}<p className="text-xs text-muted">已生成 {activeOutputs.length} 个 PDF 文件 · 共 {activeOutputPageCount} 页</p></div>
              </div>
              <div className="flex shrink-0 items-center gap-2 max-[720px]:flex-wrap max-[540px]:w-full">
                <span className="text-xs text-muted">下载格式</span>
                <div className="grid min-h-11 grid-cols-3 gap-1 rounded-[12px] border border-black/7 bg-slate-100/75 p-1" role="group" aria-label="下载格式">
                  {exportFormatOptions.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      className={cx(
                        'min-w-14 rounded-lg px-2 text-xs font-medium transition-colors duration-150 disabled:opacity-50',
                        exportFormat === option.value ? 'bg-white text-brand' : 'text-muted hover:bg-white hover:text-brand',
                      )}
                      onClick={() => setExportFormat(option.value)}
                      disabled={isBusy}
                      aria-pressed={exportFormat === option.value}
                      title={option.description}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <button className={cx(ui.primaryButton, 'shrink-0 px-6 max-[540px]:flex-1')} type="button" onClick={() => void handleDownloadAll()} disabled={isBusy}>
                  {busy === 'zipping'
                    ? <RefreshCw className="animate-spin" size={18} />
                    : downloadAllLabel.includes('ZIP')
                      ? <Archive size={18} />
                      : exportFormat === 'pdf'
                        ? <Download size={18} />
                        : <FileImage size={18} />}
                  {downloadAllLabel}
                </button>
              </div>
            </div>
            <div className="mt-5 border-t border-black/10">
              {activeOutputs.map((output, index) => {
                const remainder = workspaceMode === 'split' && isRemainderOutput(outputs, index, outputSnapshot?.mode ?? mode, outputSnapshot?.chunkSize ?? chunkSize)
                return (
                <div className="group flex min-h-[72px] animate-surface-enter items-center gap-3 border-b border-black/10 py-3 max-[540px]:flex-wrap max-[540px]:items-start" key={output.name}>
                  <span className={cx('grid size-[38px] shrink-0 place-items-center rounded-lg bg-success-soft text-success transition-[background-color,border-color,color,opacity] duration-150', remainder && 'border border-dashed border-amber-400/60 bg-amber-50 text-amber-700 opacity-80')}><FileText size={18} /></span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1 max-[540px]:pt-1">
                    <strong className="truncate text-sm">{output.name}</strong>
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
                      {output.pageCount} 页 · PDF 大小 {formatFileSize(output.bytes.byteLength)}
                      {remainder && <em className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold not-italic text-amber-700">剩余页</em>}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1.5 max-[540px]:ml-[50px] max-[540px]:w-[calc(100%-50px)]">
                    <button className={ui.secondaryButton} type="button" onClick={() => openOutputPreview(output)} disabled={isBusy} aria-label={`预览 ${output.name}`}><Eye size={17} />预览</button>
                    <button className={ui.secondaryButton} type="button" onClick={() => void handleDownloadOutput(output)} disabled={isBusy} aria-label={`${getBulkDownloadLabel(exportFormat, 1, output.pageCount)} ${output.name}`}><Download size={17} />{getBulkDownloadLabel(exportFormat, 1, output.pageCount)}</button>
                    <details className="relative">
                      <summary className="grid size-11 cursor-pointer list-none place-items-center rounded-lg border border-black/10" aria-label={`更多操作 ${output.name}`}><MoreHorizontal size={18} /></summary>
                      <div className="absolute right-0 bottom-12 z-30 flex w-44 flex-col gap-1 rounded-xl border border-black/10 bg-white p-2 shadow-raised">
                        <button type="button" className={ui.secondaryButton} disabled={isBusy} onClick={() => void handleCopyOutput(output)}><Copy size={16} />复制 PDF</button>
                        <button type="button" className={ui.secondaryButton} disabled={isBusy} onClick={async () => { try { await navigator.clipboard.writeText(output.name); setCopyNotice('文件名已复制'); setCopyNameOutput(null) } catch { setCopyNotice('无法访问剪贴板，请手动复制文件名') } }}>复制文件名</button>
                        <button type="button" className={ui.secondaryButton} disabled={isBusy || stitchBusy || pdfImageBusy || convertBusy} onClick={() => void continueOutputs([output], 'stitch')}>转图后拼接</button>
                        <button type="button" className={ui.secondaryButton} disabled={isBusy || stitchBusy || pdfImageBusy || convertBusy} onClick={() => void continueOutputs([output], 'image-convert')}>转图后压缩</button>
                        <button type="button" className={ui.secondaryButton} disabled={isBusy} onClick={() => void handleShareOutput(output)}><Share2 size={16} />分享 PDF</button>
                      </div>
                    </details>
                  </div>
                </div>
              )})}
            </div>
            <div className="tool-continue"><span>继续处理全部结果</span>
              {workspaceMode === 'split' && <button type="button" className="stitch-button" disabled={isBusy || stitchBusy || pdfImageBusy || convertBusy} onClick={() => { void continuePdfMerge(activeOutputs.map(output => new File([output.bytes as Uint8Array<ArrayBuffer>], output.name, { type: 'application/pdf' }))) }}>加入 PDF 合并</button>}
              <button type="button" className="stitch-button" disabled={isBusy || stitchBusy || pdfImageBusy || convertBusy} onClick={() => { void continueOutputs(activeOutputs, 'stitch') }}>全部转图后拼接</button>
            </div>
            <button className={cx(ui.secondaryButton, 'mt-5 max-[540px]:w-full')} type="button" onClick={workspaceMode === 'merge' ? clearMergeWorkspace : clearAll} title={workspaceMode === 'merge' ? '清空多 PDF 合并工作区' : '重新选择 PDF 文件'}>
              <PackageOpen size={18} /> {workspaceMode === 'merge' ? '处理另一组合并' : '处理另一个文件'}
            </button>
          </section>
        )}
        {((workspaceMode === 'split' && !source) || (workspaceMode === 'merge' && mergeSources.length === 0)) && (
          <p className="site-capabilities">按页数或范围分割<span aria-hidden="true">·</span>跨文件选页合并<span aria-hidden="true">·</span>PDF / JPG / PNG 导出</p>
        )}
        </div>
        <ImageStitchWorkspace active={imageWorkspace} intake={imageIntakes.stitch} onConsumed={consumeStitch} onContinue={continueImages} onBusyChange={setStitchBusy} />
        <ImageToolsWorkspace active={imageTool === 'image-pdf'} tool="image-pdf" intake={imageIntakes['image-pdf']} onConsumed={consumePdfImages} onBusyChange={setPdfImageBusy} onContinue={continueImages} onPdfContinue={files => { void continuePdfMerge(files) }} />
        <ImageToolsWorkspace active={imageTool === 'image-convert'} tool="image-convert" intake={imageIntakes['image-convert']} onConsumed={consumeConvert} onBusyChange={setConvertBusy} onContinue={continueImages} onPdfContinue={files => { void continuePdfMerge(files) }} />
      </main>

      {mobileSourceId && (() => {
        const source = mergeSources.find(item => item.id === mobileSourceId)
        if (!source) return null
        const pages = sourcePanelPages
        return <div className="fixed inset-0 z-[72] flex items-center justify-center bg-slate-950/40 p-4 max-[540px]:p-0" onMouseDown={() => setMobileSourceId(null)}>
          <div ref={sourceDialogRef} role="dialog" aria-modal="true" aria-label={`选择页面 ${source.name}`} tabIndex={-1} className="flex h-[min(90dvh,900px)] w-[min(900px,100%)] min-w-0 flex-col overflow-hidden rounded-2xl bg-white p-5 max-[540px]:h-dvh max-[540px]:rounded-none [padding-bottom:max(20px,env(safe-area-inset-bottom))] [padding-top:max(20px,env(safe-area-inset-top))]" onMouseDown={event => event.stopPropagation()}>
            <div className="flex min-w-0 items-center gap-3"><h2 className="min-w-0 flex-1 truncate font-semibold" title={source.name}>{source.name}</h2><button type="button" className={ui.iconButton} onClick={() => setMobileSourceId(null)} aria-label="关闭选页面板" data-dialog-initial-focus><X size={20} /></button></div>
            <p className="mt-2 text-sm text-muted">选择需要合并的页面 · 已选 {mergeSelectedPages.filter(page => page.sourceId === source.id).length} / {source.pageCount} 页</p>
            <button type="button" className={cx(ui.secondaryButton, 'mt-3 self-start')} disabled={isBusy} onClick={() => { setMergeSelectedPages(current => toggleSourcePages(current, pages)); setMergeOutputs([]) }}>{pages.every(page => mergeSelectedPages.some(selected => selected.id === page.id)) ? '取消全选' : '全选'}</button>
            <PageEditorGrid pages={pages} selectedIds={mergeSelectedPages.map(page => page.id)} thumbnails={thumbnails} disabled={isBusy} editing={false} showSelection thumbnailSize={thumbnailSize} scrollClassName="min-h-0 flex-1" onToggle={id => { const page = pages.find(page => page.id === id); if (page) handleToggleMergePage(page) }} onMove={() => {}} onMoveTo={() => {}} onOpen={id => setPreviewContext({ pages, index: pages.findIndex(page => page.id === id), label: source.name, mode: 'merge' })} onRequestThumbnail={requestThumbnail} />
            <button type="button" className={cx(ui.primaryButton, 'mt-4')} onClick={() => setMobileSourceId(null)}>完成选页</button>
          </div>
        </div>
      })()}

      <footer className="site-footer" data-app-content><span className="site-footer-brand">PDF Flow</span><span><ShieldCheck size={14} aria-hidden="true" /> 本地处理 · 文件不会上传</span></footer>

      {showHistory && (
        <div className="fixed inset-0 z-60 flex animate-fade-in justify-end bg-slate-950/40 backdrop-blur-[4px]" role="presentation" onMouseDown={() => setShowHistory(false)}>
          <aside ref={historyDialogRef} className="flex h-full w-[min(430px,100%)] animate-drawer-enter flex-col overscroll-contain border-l border-white/70 bg-canvas shadow-raised max-[540px]:w-full max-[540px]:border-l-0" role="dialog" aria-modal="true" aria-labelledby="history-title" tabIndex={-1} onMouseDown={(event) => event.stopPropagation()}>
            <div className="flex min-h-[92px] items-center justify-between gap-4 border-b border-black/10 px-5.5 pt-[max(22px,env(safe-area-inset-top))] pb-4.5">
              <div>
                <p className="m-0 flex items-center gap-1.5 text-xs font-semibold text-brand"><CalendarClock size={15} /> 当前设备</p>
                <h2 className="mt-1 text-[23px] font-semibold" id="history-title">历史记录</h2>
              </div>
              <button className={ui.iconButton} type="button" onClick={() => setShowHistory(false)} aria-label="关闭历史记录" data-dialog-initial-focus><X size={19} /></button>
            </div>
            <div className="mx-4.5 mt-4 flex items-start gap-2 rounded-lg border border-brand/10 bg-brand-soft p-3 text-xs leading-relaxed text-slate-600"><LockKeyhole className="mt-px shrink-0" size={16} /><span>这里只保存操作信息，不保存原始或输出 PDF。</span></div>
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4.5 pt-3.5 pb-5">
              {historyEntries.length === 0 ? (
                <div className="my-auto flex flex-col items-center px-5 py-9 text-center text-muted">
                  <span className="mb-3.5 grid size-[50px] place-items-center rounded-lg bg-brand-soft text-brand"><HistoryIcon size={24} /></span>
                  <strong className="text-[15px] text-ink">还没有历史记录</strong>
                  <p className="mt-2 max-w-[260px] text-xs leading-relaxed">成功完成一次分割后，记录会保存在这台设备。</p>
                </div>
              ) : historyEntries.map((entry) => (
                <article className="relative flex min-h-[108px] animate-history-enter gap-3 overflow-hidden rounded-lg border border-line bg-white py-3.5 pr-2.5 pl-4" key={entry.id}>
                  <span className={cx('absolute inset-y-4 left-0 w-0.5 bg-brand', entry.mode === 'each' && 'bg-success', entry.mode === 'custom' && 'bg-coral')} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-3">
                      <strong className="truncate text-sm" title={entry.sourceName}>{entry.sourceName}</strong>
                      <time className="shrink-0 text-[11px] text-faint tabular-nums" dateTime={entry.createdAt}>{dateFormatter.format(new Date(entry.createdAt))}</time>
                    </div>
                    <p className="my-2 text-xs text-muted">{entry.modeSummary}</p>
                    <div className="flex flex-wrap gap-1.5">
                      <span className="rounded-md bg-slate-100 px-2 py-1 text-[11px] text-muted tabular-nums">{entry.pageCount} 页</span>
                      <span className="rounded-md bg-slate-100 px-2 py-1 text-[11px] text-muted tabular-nums">{entry.outputCount} 份</span>
                      <span className="rounded-md bg-slate-100 px-2 py-1 text-[11px] text-muted tabular-nums">{formatFileSize(entry.outputBytes)}</span>
                    </div>
                  </div>
                  <button
                    className={cx(ui.iconButton, 'hover:bg-danger-soft hover:text-danger')}
                    type="button"
                    onClick={() => setHistoryEntries(removeHistory(entry.id))}
                    aria-label={`删除 ${entry.sourceName} 的记录`}
                    title="删除记录"
                  ><Trash2 size={16} /></button>
                </article>
              ))}
            </div>
            {historyEntries.length > 0 && (
              <div className="border-t border-black/10 px-4.5 pt-3.5 pb-[max(18px,env(safe-area-inset-bottom))]">
                {confirmClearHistory ? (
                  <div className="flex min-h-[42px] items-center gap-2">
                    <span className="flex-1 text-xs text-muted">确定清空全部记录？</span>
                    <button className="min-h-9 rounded-md border-0 bg-danger px-3 text-sm text-white" type="button" onClick={handleClearHistory}>清空</button>
                    <button className="min-h-9 rounded-md border-0 bg-slate-200 px-3 text-sm text-ink" type="button" onClick={() => setConfirmClearHistory(false)}>取消</button>
                  </div>
                ) : (
                  <button className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-danger/15 bg-transparent text-sm text-danger" type="button" onClick={() => setConfirmClearHistory(true)}><Trash2 size={16} /> 清空全部记录</button>
                )}
                <small className="mt-2 block text-center text-[11px] text-faint">自动保留最近 30 天，最多 20 条</small>
              </div>
            )}
          </aside>
        </div>
      )}

      {previewPage && previewContext && (
        <div
          className="fixed inset-0 z-[76] grid animate-fade-in place-items-center bg-[#0a0f16]/85 p-[max(18px,env(safe-area-inset-top))_max(18px,env(safe-area-inset-right))_max(18px,env(safe-area-inset-bottom))_max(18px,env(safe-area-inset-left))] backdrop-blur-[10px] max-[540px]:p-0"
          role="presentation"
          onMouseDown={closePagePreview}
          onTouchStart={(event) => { touchStartXRef.current = event.changedTouches[0]?.clientX ?? null }}
          onTouchEnd={(event) => handlePreviewTouchEnd(event.changedTouches[0]?.clientX ?? 0)}
        >
          <div ref={previewDialogRef} className="relative flex h-full w-[min(1180px,100%)] animate-preview-enter flex-col overflow-hidden overscroll-contain rounded-lg border border-white/10 bg-[#1a212b]/90 shadow-[0_30px_90px_rgba(0,0,0,.4)] max-[540px]:rounded-none max-[540px]:border-0" role="dialog" aria-modal="true" aria-label={`当前第 ${previewContext.index + 1} 页高清预览`} tabIndex={-1} onMouseDown={(event) => event.stopPropagation()}>
            <div className="flex min-h-[62px] items-center justify-between gap-3 border-b border-white/10 bg-[#10161e]/75 py-2 pr-2.5 pl-4.5 text-white">
              <span className="min-w-0 text-[13px] font-semibold">
                <strong className="block truncate">{previewContext?.label}</strong>
                <small className="font-normal text-white/65 tabular-nums">{previewContext.index + 1} / {previewContext.pages.length} · 原第 {previewPage.sourcePageIndex + 1} 页{previewPage.rotation ? ` · 旋转 ${previewPage.rotation}°` : ''}</small>
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  className={cx(
                    'grid size-11 place-items-center rounded-lg border transition-colors',
                    previewPageSelected ? 'border-brand bg-brand text-white' : 'border-white/15 bg-white/10 text-white hover:bg-white/20',
                  )}
                  type="button"
                  onClick={() => {
                    if (previewContext.mode === 'merge' && previewPage.sourceId && previewPage.sourceName) {
                      handleToggleMergePage(previewPage as MergePage)
                    } else {
                      handleTogglePage(previewPage.id)
                    }
                  }}
                  disabled={isBusy || (previewContext.mode === 'split' && !editorExpanded && mode !== 'custom')}
                  aria-pressed={previewPageSelected}
                  aria-label={previewPageSelected ? '取消选中当前页面' : '选中当前页面'}
                  title={previewPageSelected ? '取消选中' : '选中本页'}
                >
                  <Check size={17} />
                </button>
                <button className="tooltip-button grid size-11 shrink-0 place-items-center rounded-lg border border-white/10 bg-white/10" type="button" onClick={closePagePreview} aria-label="关闭高清预览" title="关闭" data-dialog-initial-focus><X size={20} /></button>
              </div>
            </div>
            <div className="grid min-h-0 flex-1 place-items-center overflow-auto px-[72px] py-5 max-[540px]:p-3">
              {previewLoading && <div className="flex items-center gap-2.5 text-[13px] text-white/75"><RefreshCw className="animate-spin" size={24} /><span>正在生成高清预览</span></div>}
              {previewImage && <img className="block max-h-full max-w-full animate-preview-image-enter bg-white shadow-[0_18px_46px_rgba(0,0,0,.34)] max-[540px]:max-h-[calc(100vh-118px)]" src={previewImage} alt={`当前第 ${previewContext.index + 1} 页高清预览`} />}
            </div>
            <button className="tooltip-button absolute top-1/2 left-3.5 z-2 grid size-[46px] -translate-y-1/2 place-items-center rounded-lg border border-white/10 bg-white/10 text-white transition-colors hover:bg-white/20 disabled:cursor-default disabled:opacity-20 max-[540px]:top-auto max-[540px]:bottom-[max(12px,env(safe-area-inset-bottom))] max-[540px]:left-[calc(50%-52px)] max-[540px]:size-[42px] max-[540px]:translate-y-0 max-[540px]:bg-[#10161e]/80" type="button" onClick={() => movePreview(-1)} disabled={previewContext.index === 0} aria-label="上一页" title="上一页"><ChevronLeft size={24} /></button>
            <button className="tooltip-button absolute top-1/2 right-3.5 z-2 grid size-[46px] -translate-y-1/2 place-items-center rounded-lg border border-white/10 bg-white/10 text-white transition-colors hover:bg-white/20 disabled:cursor-default disabled:opacity-20 max-[540px]:top-auto max-[540px]:right-[calc(50%-52px)] max-[540px]:bottom-[max(12px,env(safe-area-inset-bottom))] max-[540px]:size-[42px] max-[540px]:translate-y-0 max-[540px]:bg-[#10161e]/80" type="button" onClick={() => movePreview(1)} disabled={previewContext.index === previewContext.pages.length - 1} aria-label="下一页" title="下一页"><ChevronRight size={24} /></button>
          </div>
        </div>
      )}

      {copyNotice && (
        <div className={ui.toast} role="status" aria-live="polite" data-app-content>
          <Check size={18} />
          <span className="flex-1">{copyNotice}{copyNameOutput && <span className="block">可复制的文件名：{copyNameOutput.name}</span>}</span>
          <button className="grid size-9 place-items-center rounded-md border-0 bg-transparent text-white/75" type="button" onClick={() => setCopyNotice('')} aria-label="关闭提示"><X size={16} /></button>
        </div>
      )}

      {needRefresh && (
        <div className={ui.toast} role="status" data-app-content>
          <RefreshCw size={18} />
          <span className="flex-1">新版本已准备好</span>
          <button className="h-9 rounded-md border-0 bg-brand px-3 font-semibold text-white" type="button" onClick={() => void updateServiceWorker(true)}>立即更新</button>
          <button className="grid size-9 place-items-center rounded-md border-0 bg-transparent text-white/75" type="button" onClick={() => setNeedRefresh(false)} aria-label="稍后更新"><X size={16} /></button>
        </div>
      )}

      {showInstallHelp && (
        <div className="fixed inset-0 z-75 grid animate-fade-in place-items-center bg-slate-950/45 p-5 backdrop-blur-[10px]" role="presentation" onMouseDown={() => setShowInstallHelp(false)}>
          <div ref={installDialogRef} className="relative w-[min(420px,100%)] animate-preview-enter overscroll-contain rounded-2xl border border-line bg-white p-7 text-center shadow-raised" role="dialog" aria-modal="true" aria-labelledby="install-title" tabIndex={-1} onMouseDown={(event) => event.stopPropagation()}>
            <button className={cx(ui.iconButton, 'absolute top-2.5 right-2.5')} type="button" onClick={() => setShowInstallHelp(false)} aria-label="关闭" data-dialog-initial-focus><X size={18} /></button>
            <span className="mx-auto mb-4 grid size-[52px] place-items-center rounded-lg bg-brand-soft text-brand"><Download size={24} /></span>
            <h2 className="text-[21px] font-semibold" id="install-title">安装到设备</h2>
            <div className="my-5 text-left text-sm leading-relaxed text-muted">
              <p className="border-t border-black/10 py-3"><strong>iPhone：</strong>在 Safari 中点击“分享”，再选择“添加到主屏幕”。</p>
              <p className="border-y border-black/10 py-3"><strong>Mac：</strong>在 Safari 的“文件”菜单中选择“添加到程序坞”。</p>
            </div>
            <button className={ui.primaryButton} type="button" onClick={() => setShowInstallHelp(false)}>知道了</button>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
