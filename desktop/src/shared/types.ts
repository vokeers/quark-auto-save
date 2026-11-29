export type ThemeMode = 'system' | 'light' | 'dark'
export type DeleteMode = 'recycle' | 'permanent'

export interface SignParams {
  kps: string
  sign: string
  vcode: string
}

export type PowerAction = 'shutdown' | 'sleep' | 'hibernate'

export interface DownloadConfig {
  root: string
  fileConcurrency: number
  connections: number
  deleteMode: DeleteMode
  /** 全部任务下载完成后执行电源操作 */
  shutdownOnComplete: boolean
  /** 倒计时（秒），0 表示立即执行 */
  shutdownDelay: number
  /** 完成后执行的动作：关机 / 睡眠 / 休眠 */
  powerAction: PowerAction
}

/** 自动关机/睡眠/休眠计划：null 表示没有待执行的操作 */
export interface ShutdownState {
  executeAt: number
  action: PowerAction
}

export interface PanHubConfig {
  base: string
  ticket: string
  ticketExp: number
}

export interface MagnetConfig {
  /** 手动指定入口（优先于自动解算，留空则只用自动） */
  manualBase: string
  /** 是否自动从地址公报页解算当前镜像 */
  autoMirror: boolean
  /** 上次验证可用的入口 */
  base: string
  /** 入口缓存过期时间（毫秒时间戳） */
  baseExpireAt: number
  /** 磁力下载目录 */
  dir: string
  /** 同时下载的磁力任务数 */
  maxConcurrent: number
  /** 上传限速（KB/s），0 表示不限速；默认 1024（1 MB/s） */
  uploadLimit: number
  /** 完成后是否继续做种 */
  seedAfterComplete: boolean
  /** 磁力搜索结果屏蔽成人内容（默认开启） */
  blockAdult: boolean
}

/** 地址公报页解算出的候选入口 */
export interface MagnetCandidate {
  url: string
  host: string
  code: string
  domain: string
  source: 'current' | 'previous' | 'manual' | 'cached'
  ok?: boolean
  latencyMs?: number
  error?: string
}

export interface MagnetBaseInfo {
  base: string
  candidates: MagnetCandidate[]
  manualBase: string
  autoMirror: boolean
  resolvedAt: number
  error?: string
}

export interface MagnetItem {
  hash: string
  title: string
  category: string
  size: string
  addedAt: string
  lastSeen: string
  detailPath: string
}

export interface MagnetSearchFilters {
  /** 0 全部 / 1 影视 / 2 音乐 / 3 图像 / 4 文档书籍 / 5 压缩文件 / 6 安装包 / 7 其他 */
  category: number
  /** 0 相关度 / 1 体积最大 / 2 最新添加 / 3 热度 / 4 最近发现 */
  order: number
  /** '' / day / week / month / year / year3 / year5 */
  dateRange: string
  minSize: string
  maxSize: string
  ext: string
  /** 是否屏蔽成人内容；未传时使用设置中的默认值（默认开启） */
  blockAdult?: boolean
}

export interface MagnetSearchResult {
  items: MagnetItem[]
  total: number
  page: number
  hasMore: boolean
  base: string
  keyword: string
  elapsedMs: number
  /** 当前页因“屏蔽成人内容”而隐藏的结果数 */
  filteredAdult?: number
}

export type MagnetTaskStatus =
  | 'queued'
  | 'metadata'
  | 'selecting'
  | 'downloading'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'canceled'

export interface MagnetTaskFile {
  index: number
  name: string
  length: number
  selected: boolean
}

export interface MagnetTask {
  id: string
  title: string
  hash: string
  magnet: string
  dir: string
  status: MagnetTaskStatus
  progress: number
  downloaded: number
  total: number
  speedBps: number
  uploadSpeedBps: number
  peers: number
  seed: boolean
  files: MagnetTaskFile[]
  error?: string
  /** 下载中长时间没有速度，建议换资源 */
  stalled?: boolean
  createdAt: string
  updatedAt: string
}

export interface MagnetTaskCreateInput {
  hash: string
  title: string
  magnet?: string
}

export interface AppConfig {
  autoLaunch: boolean
  minimizeToTray: boolean
  theme: ThemeMode
}

export interface RuntimeConfig {
  account: {
    cookie: string
    nickname: string
    memberType: string
    totalCapacity: number
    useCapacity: number
  }
  checkin: SignParams & {
    auto: boolean
    time: string
    lastDate: string
    lastResult: string
  }
  download: DownloadConfig
  panhub: PanHubConfig
  magnet: MagnetConfig
  app: AppConfig
}

export interface PublicConfig {
  account: {
    nickname: string
    cookieSet: boolean
    memberType: string
    totalCapacity: number
    useCapacity: number
  }
  checkin: {
    configured: boolean
    auto: boolean
    time: string
    lastDate: string
    lastResult: string
  }
  download: DownloadConfig
  panhub: { base: string; ticketExp: number }
  magnet: MagnetConfig
  app: AppConfig
}

export interface ConfigPatch {
  account?: { cookie?: string }
  checkin?: Partial<SignParams> & { auto?: boolean; time?: string; clear?: boolean }
  download?: Partial<DownloadConfig>
  panhub?: { base?: string }
  magnet?: Partial<MagnetConfig>
  app?: Partial<AppConfig>
}

export interface AccountInfo {
  nickname: string
  avatarUri?: string
  memberType?: string
  totalCapacity?: number
  useCapacity?: number
}

export interface MemberInfo {
  memberType: string
  totalCapacity: number
  useCapacity: number
}

export interface SearchResult {
  tid: string
  title: string
  url: string
  password: string
  datetime: string
  score: number
}

export interface SearchProgress {
  sessionId: string
  type: 'chunk' | 'done' | 'error'
  results: SearchResult[]
  total: number
  message?: string
  safeMode?: boolean
}

export interface ResolvedShare {
  shareUrl: string
  passcode: string
  name: string
  fallback: boolean
  message?: string
}

export interface ShareItem {
  fid: string
  shareFidToken: string
  name: string
  size: number
  dir: boolean
  updatedAt?: number
}

export interface ShareTree {
  pwdId: string
  stoken: string
  passcode: string
  title: string
  items: ShareItem[]
}

export interface SelectedItem {
  fid: string
  shareFidToken: string
  name: string
  dir: boolean
  size: number
}

export type TaskFileStatus = 'pending' | 'downloading' | 'done' | 'failed' | 'skipped'

export interface TaskFile {
  fid: string
  name: string
  relativePath: string
  size: number
  downloaded: number
  status: TaskFileStatus
  error?: string
  localPath: string
}

export type TaskStatus =
  | 'created'
  | 'saving'
  | 'listing'
  | 'downloading'
  | 'paused'
  | 'downloaded'
  | 'deleting'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'canceled'

export interface Task {
  id: string
  title: string
  keyword: string
  shareUrl: string
  passcode: string
  pwdId: string
  shareStoken?: string
  selected: SelectedItem[]
  cloudDirPath: string
  cloudDirFid?: string
  localDir: string
  /** 创建任务时的下载根目录，用于「清空云端和本地」时校验删除范围 */
  localRoot?: string
  status: TaskStatus
  message?: string
  error?: string
  createdAt: string
  updatedAt: string
  files: TaskFile[]
  totalBytes: number
  downloadedBytes: number
  speedBps: number
  deleteMode: DeleteMode
}

export interface TaskCreateInput {
  keyword: string
  title: string
  shareUrl: string
  shareStoken?: string
  passcode: string
  selected: SelectedItem[]
}

export interface TaskClearResult {
  cloudDeleted: boolean
  localDeleted: boolean
}

export interface CloudCleanupResult {
  deletedCount: number
  failedCount: number
  beforeUsed: number
  afterUsed: number
  totalCapacity: number
  freedBytes: number
}

export interface LogLine {
  id: string
  time: string
  level: 'debug' | 'info' | 'warn' | 'error'
  scope: string
  message: string
}

/** 签到参数来源判定：ready=参数齐备 / pc=只有 PC 端 CK / none=都没有 */
export type SignCookieKind = 'ready' | 'pc' | 'none'

export interface SignStatus {
  configured: boolean
  cookieKind: SignCookieKind
  auto: boolean
  time: string
  lastDate: string
  lastResult: string
  todaySigned: boolean
}

export interface SignResult {
  success: boolean
  alreadySigned?: boolean
  rewardBytes?: number
  message: string
  progress?: string
  totalCapacity?: number
  signRewardTotal?: number
}

export interface QrLoginSession {
  sessionId: string
  imageDataUrl: string
  expiresAt: number
}

export interface QrLoginPollResult {
  status: 'waiting' | 'confirmed' | 'expired' | 'error'
  account?: AccountInfo
  message?: string
}
export interface AppInfo {
  version: string
  userData: string
  platform: string
}

export interface IpcApi {
  config: {
    get: () => Promise<PublicConfig>
    update: (patch: ConfigPatch) => Promise<PublicConfig>
    chooseFolder: () => Promise<string | null>
    openUserData: () => Promise<void>
  }
  account: {
    verify: (cookie?: string) => Promise<AccountInfo>
    qrStart: () => Promise<QrLoginSession>
    qrPoll: (sessionId: string) => Promise<QrLoginPollResult>
    qrCancel: (sessionId: string) => Promise<void>
  }
  panhub: {
    search: (keyword: string) => Promise<string>
    cancel: (sessionId: string) => Promise<void>
    resolve: (tid: string, keyword: string) => Promise<ResolvedShare>
  }
  share: {
    open: (shareUrl: string, passcode: string) => Promise<ShareTree>
    list: (pwdId: string, stoken: string, pdirFid: string) => Promise<ShareItem[]>
  }
  tasks: {
    list: () => Promise<Task[]>
    create: (input: TaskCreateInput) => Promise<Task>
    pause: (id: string) => Promise<Task>
    resume: (id: string) => Promise<Task>
    cancel: (id: string) => Promise<Task>
    retry: (id: string) => Promise<Task>
    switchNode: (id: string) => Promise<Task>
    deleteCloud: (id: string) => Promise<Task>
    clearCloudAndLocal: (id: string) => Promise<TaskClearResult>
    cleanCloudCache: () => Promise<CloudCleanupResult>
    openFolder: (id: string) => Promise<void>
    remove: (id: string) => Promise<void>
  }
  checkin: {
    status: () => Promise<SignStatus>
    now: (params?: SignParams) => Promise<SignResult>
  }
  app: {
    info: () => Promise<AppInfo>
    openExternal: (url: string) => Promise<void>
  }
  system: {
    shutdownState: () => Promise<ShutdownState | null>
    cancelShutdown: () => Promise<void>
  }
  magnet: {
    base: () => Promise<MagnetBaseInfo>
    refreshBase: (force?: boolean) => Promise<MagnetBaseInfo>
    useBase: (url: string) => Promise<MagnetBaseInfo>
    search: (keyword: string, page?: number, filters?: MagnetSearchFilters) => Promise<MagnetSearchResult>
    detail: (hash: string) => Promise<{ magnet: string; title: string }>
    openSystem: (magnet: string) => Promise<void>
  }
  magnetTasks: {
    list: () => Promise<MagnetTask[]>
    create: (input: MagnetTaskCreateInput) => Promise<MagnetTask>
    start: (id: string, files?: number[]) => Promise<MagnetTask>
    pause: (id: string) => Promise<MagnetTask>
    resume: (id: string) => Promise<MagnetTask>
    stopSeed: (id: string) => Promise<MagnetTask>
    remove: (id: string, deleteFiles?: boolean) => Promise<void>
    openFolder: (id: string) => Promise<void>
  }
  logs: {
    list: () => Promise<LogLine[]>
    clear: () => Promise<void>
  }
  events: {
    onSearch: (cb: (progress: SearchProgress) => void) => () => void
    onTask: (cb: (task: Task) => void) => () => void
    onLog: (cb: (line: LogLine) => void) => () => void
    onSign: (cb: (result: SignResult) => void) => () => void
    onAccount: (cb: (account: PublicConfig['account']) => void) => () => void
    onShutdown: (cb: (state: ShutdownState | null) => void) => () => void
    onMagnetTask: (cb: (task: MagnetTask) => void) => () => void
  }
}
