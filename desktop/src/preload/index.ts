import { contextBridge, ipcRenderer } from 'electron'
import type { IpcApi, LogLine, SearchProgress, ShutdownState, SignResult, Task } from '../shared/types'

const invoke = ipcRenderer.invoke.bind(ipcRenderer)

function on<T>(channel: string, callback: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: IpcApi = {
  config: {
    get: () => invoke('config:get'),
    update: (patch) => invoke('config:update', patch),
    chooseFolder: () => invoke('config:chooseFolder'),
    openUserData: () => invoke('config:openUserData')
  },
  account: {
    verify: (cookie) => invoke('account:verify', cookie)
  },
  panhub: {
    search: (keyword) => invoke('panhub:search', keyword),
    cancel: (sessionId) => invoke('panhub:cancel', sessionId),
    resolve: (tid, keyword) => invoke('panhub:resolve', tid, keyword)
  },
  share: {
    open: (shareUrl, passcode) => invoke('share:open', shareUrl, passcode),
    list: (pwdId, stoken, pdirFid) => invoke('share:list', pwdId, stoken, pdirFid)
  },
  tasks: {
    list: () => invoke('tasks:list'),
    create: (input) => invoke('tasks:create', input),
    pause: (id) => invoke('tasks:pause', id),
    resume: (id) => invoke('tasks:resume', id),
    cancel: (id) => invoke('tasks:cancel', id),
    retry: (id) => invoke('tasks:retry', id),
    switchNode: (id) => invoke('tasks:switchNode', id),
    setConnections: (id, connections) => invoke('tasks:setConnections', id, connections),
    deleteCloud: (id) => invoke('tasks:deleteCloud', id),
    openFolder: (id) => invoke('tasks:openFolder', id),
    remove: (id) => invoke('tasks:remove', id)
  },
  checkin: {
    status: () => invoke('checkin:status'),
    now: (params) => invoke('checkin:now', params)
  },
  app: {
    info: () => invoke('app:info'),
    setAutoLaunch: (enabled) => invoke('app:setAutoLaunch', enabled),
    openExternal: (url) => invoke('app:openExternal', url)
  },
  system: {
    shutdownState: () => invoke('system:shutdownState'),
    cancelShutdown: () => invoke('system:cancelShutdown')
  },
  logs: {
    list: () => invoke('logs:list'),
    clear: () => invoke('logs:clear')
  },
  events: {
    onSearch: (cb) => on<SearchProgress>('search:event', cb),
    onTask: (cb) => on<Task>('task:update', cb),
    onLog: (cb) => on<LogLine>('log:line', cb),
    onSign: (cb) => on<SignResult>('checkin:result', cb),
    onAccount: (cb) => on<Parameters<typeof cb>[0]>('account:update', cb),
    onNavigate: (cb) => on<string>('app:navigate', cb),
    onShutdown: (cb) => on<ShutdownState | null>('app:shutdown', cb)
  }
}

contextBridge.exposeInMainWorld('api', api)
