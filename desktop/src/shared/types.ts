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
  app: AppConfig
}

export interface ConfigPatch {
  account?: { cookie?: string }
  checkin?: Partial<SignParams> & { auto?: boolean; time?: string; clear?: boolean }
  download?: Partial<DownloadConfig>
  panhub?: { base?: string }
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
    setConnections: (id: string, connections: number) => Promise<Task>
    deleteCloud: (id: string) => Promise<Task>
    openFolder: (id: string) => Promise<void>
    remove: (id: string) => Promise<void>
  }
  checkin: {
    status: () => Promise<SignStatus>
    now: (params?: SignParams) => Promise<SignResult>
  }
  app: {
    info: () => Promise<AppInfo>
    setAutoLaunch: (enabled: boolean) => Promise<boolean>
    openExternal: (url: string) => Promise<void>
  }
  system: {
    shutdownState: () => Promise<ShutdownState | null>
    cancelShutdown: () => Promise<void>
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
    onNavigate: (cb: (page: string) => void) => () => void
    onShutdown: (cb: (state: ShutdownState | null) => void) => () => void
  }
}
