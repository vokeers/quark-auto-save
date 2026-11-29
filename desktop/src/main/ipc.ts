import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type { ConfigStore } from './config'
import type { CheckinService } from './services/checkin'
import type { TaskManager } from './services/taskManager'
import type { MagnetSite } from './services/magnetSite'
import type { TorrentManager } from './services/torrentManager'
import { PanHubClient } from './services/panhub'
import { quarkQrLogin } from './services/quarkQrLogin'
import { QuarkClient } from './services/quark'
import { logger } from './logger'
import type {
  ConfigPatch,
  MagnetSearchFilters,
  MagnetTaskCreateInput,
  ShareItem,
  SignParams,
  TaskCreateInput
} from '../shared/types'

let mainWindow: BrowserWindow | null = null
let panhubClient: PanHubClient | null = null
let panhubBase = ''

export function setIpcWindow(window: BrowserWindow | null): void {
  mainWindow = window
}

function send(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function toShareItem(item: {
  fid: string
  file_name: string
  size?: number
  dir?: boolean
  updated_at?: number
  share_fid_token?: string
}): ShareItem {
  return {
    fid: item.fid,
    shareFidToken: item.share_fid_token || '',
    name: item.file_name,
    size: Number(item.size) || 0,
    dir: Boolean(item.dir),
    updatedAt: item.updated_at
  }
}

export function registerIpc(options: {
  config: ConfigStore
  checkin: CheckinService
  tasks: TaskManager
  magnet: MagnetSite
  torrents: TorrentManager
}): void {
  const { config, checkin, tasks, magnet, torrents } = options

  const getPanHub = (): PanHubClient => {
    const base = config.get().panhub.base
    if (!panhubClient || base !== panhubBase) {
      panhubBase = base
      panhubClient = new PanHubClient({
        base,
        getTicket: () => ({
          ticket: config.get().panhub.ticket,
          exp: config.get().panhub.ticketExp
        }),
        setTicket: (ticket, exp) => config.setTicket(ticket, exp)
      })
    }
    return panhubClient
  }

  const searchSessions = new Map<string, AbortController>()

  ipcMain.handle('config:get', () => config.publicConfig())

  ipcMain.handle('config:update', (_event, patch: ConfigPatch) => {
    const updated = config.patch(patch)
    if (patch.app && typeof patch.app.autoLaunch === 'boolean' && app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: patch.app.autoLaunch, args: ['--hidden'] })
    }
    if (patch.download && patch.download.shutdownOnComplete === false) {
      tasks.cancelShutdown('已关闭「下载完成后的电源操作」，取消待执行的操作')
    }
    if (patch.magnet && typeof patch.magnet.uploadLimit === 'number') {
      torrents.setUploadLimit(updated.magnet.uploadLimit)
    }
    return updated
  })

  ipcMain.handle('system:shutdownState', () => tasks.getShutdownState())
  ipcMain.handle('system:cancelShutdown', () => {
    tasks.cancelShutdown('用户取消电源操作')
  })

  ipcMain.handle('magnet:base', () => magnet.getBaseInfo())
  ipcMain.handle('magnet:refreshBase', (_event, force?: boolean) => magnet.resolveBase(Boolean(force)))
  ipcMain.handle('magnet:useBase', (_event, url: string) => magnet.useBase(String(url)))
  ipcMain.handle('magnet:search', (_event, keyword: string, page?: number, filters?: MagnetSearchFilters) =>
    magnet.search(String(keyword), Number(page) || 1, filters)
  )
  ipcMain.handle('magnet:detail', (_event, hash: string) => magnet.detail(String(hash)))
  ipcMain.handle('magnet:openSystem', async (_event, link: string) => {
    if (!/^magnet:\?xt=urn:btih:/i.test(String(link))) throw new Error('不是合法的磁力链接')
    await shell.openExternal(String(link))
  })

  ipcMain.handle('magnetTasks:list', () => torrents.list())
  ipcMain.handle('magnetTasks:create', (_event, input: MagnetTaskCreateInput) => torrents.create(input))
  ipcMain.handle('magnetTasks:start', (_event, id: string, files?: number[]) =>
    torrents.start(String(id), Array.isArray(files) ? files.map((item) => Number(item)) : undefined)
  )
  ipcMain.handle('magnetTasks:pause', (_event, id: string) => torrents.pause(String(id)))
  ipcMain.handle('magnetTasks:resume', (_event, id: string) => torrents.resume(String(id)))
  ipcMain.handle('magnetTasks:stopSeed', (_event, id: string) => torrents.stopSeed(String(id)))
  ipcMain.handle('magnetTasks:remove', (_event, id: string, deleteFiles?: boolean) =>
    torrents.remove(String(id), Boolean(deleteFiles))
  )
  ipcMain.handle('magnetTasks:openFolder', (_event, id: string) => torrents.openFolder(String(id)))

  ipcMain.handle('config:chooseFolder', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择下载目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  ipcMain.handle('config:openUserData', async () => {
    const error = await shell.openPath(app.getPath('userData'))
    if (error) throw new Error(error)
  })

  ipcMain.handle('account:qrStart', () => quarkQrLogin.start())
  ipcMain.handle('account:qrPoll', async (_event, sessionId: string) => {
    const result = await quarkQrLogin.poll(String(sessionId))
    if (result.status === 'confirmed' && result.account && result.cookie) {
      config.patch({ account: { cookie: result.cookie } })
      config.setAccountInfo(
        result.account.nickname,
        result.account.memberType || 'NORMAL',
        Number(result.account.totalCapacity) || 0,
        Number(result.account.useCapacity) || 0
      )
      send('account:update', config.publicConfig().account)
      return { status: result.status, account: result.account }
    }
    return { status: result.status, account: result.account, message: result.message }
  })
  ipcMain.handle('account:qrCancel', (_event, sessionId: string) => {
    quarkQrLogin.cancel(String(sessionId))
  })
  ipcMain.handle('account:verify', async (_event, cookie?: string) => {
    const input = typeof cookie === 'string' ? cookie.trim() : ''
    const cookieValue = input || config.get().account.cookie
    if (!cookieValue) throw new Error('请粘贴夸克 CK')
    const client = new QuarkClient(cookieValue)
    const info = await client.accountInfo()
    const member = await client.memberInfo().catch(() => null)
    if (input) config.patch({ account: { cookie: input } })
    const existing = config.get().account
    config.setAccountInfo(
      info.nickname,
      member?.memberType || existing.memberType,
      member?.totalCapacity ?? existing.totalCapacity,
      member?.useCapacity ?? existing.useCapacity
    )
    logger.info('账号', `CK 校验成功：${info.nickname}（${member?.memberType || '类型未知'}）`)
    return { ...info, ...(member || {}) }
  })

  ipcMain.handle('panhub:search', async (_event, keyword: string) => {
    const term = String(keyword || '').trim()
    if (!term) throw new Error('请输入搜索关键词')
    const sessionId = randomUUID()
    const controller = new AbortController()
    searchSessions.set(sessionId, controller)
    const client = getPanHub()

    setTimeout(() => {
      void (async () => {
        try {
          await client.search(
            term,
            (event) => {
              send('search:event', {
                sessionId,
                type: event.type,
                results: event.results,
                total: event.total,
                message: event.message,
                safeMode: event.safeMode
              })
            },
            controller.signal
          )
        } catch (error) {
          if (!controller.signal.aborted) {
            const message = error instanceof Error ? error.message : String(error)
            send('search:event', {
              sessionId,
              type: 'error',
              results: [],
              total: 0,
              message
            })
            logger.warn('搜索', message)
          }
        } finally {
          searchSessions.delete(sessionId)
        }
      })()
    }, 80)
    return sessionId
  })

  ipcMain.handle('panhub:cancel', async (_event, sessionId: string) => {
    searchSessions.get(String(sessionId))?.abort()
    searchSessions.delete(String(sessionId))
  })

  ipcMain.handle('panhub:resolve', async (_event, tid: string, keyword: string) => {
    return getPanHub().resolve(String(tid), String(keyword || ''))
  })

  ipcMain.handle('share:open', async (_event, shareUrl: string, passcode: string) => {
    const cookie = config.get().account.cookie
    if (!cookie) throw new Error('请先配置夸克 CK')
    const parsed = QuarkClient.parseShareUrl(String(shareUrl || ''))
    const client = new QuarkClient(cookie)
    const finalPasscode = String(passcode || '').trim() || parsed.passcode
    const token = await client.shareToken(parsed.pwdId, finalPasscode)
    const items = await client.shareDetail(parsed.pwdId, token.stoken, '0')
    return {
      pwdId: parsed.pwdId,
      stoken: token.stoken,
      passcode: finalPasscode,
      title: typeof token.title === 'string' ? token.title : '',
      items: items.map((item) => toShareItem(item))
    }
  })

  ipcMain.handle('share:list', async (_event, pwdId: string, stoken: string, pdirFid: string) => {
    const cookie = config.get().account.cookie
    if (!cookie) throw new Error('请先配置夸克 CK')
    const client = new QuarkClient(cookie)
    const items = await client.shareDetail(String(pwdId), String(stoken), String(pdirFid || '0'))
    return items.map((item) => toShareItem(item))
  })

  ipcMain.handle('tasks:list', () => tasks.list())

  ipcMain.handle('tasks:create', (_event, input: TaskCreateInput) => {
    return tasks.create(input)
  })

  ipcMain.handle('tasks:pause', (_event, id: string) => tasks.pause(String(id)))
  ipcMain.handle('tasks:resume', (_event, id: string) => tasks.resume(String(id)))
  ipcMain.handle('tasks:cancel', (_event, id: string) => tasks.cancel(String(id)))
  ipcMain.handle('tasks:retry', (_event, id: string) => tasks.retry(String(id)))
  ipcMain.handle('tasks:switchNode', (_event, id: string) => tasks.switchNode(String(id)))
  ipcMain.handle('tasks:deleteCloud', (_event, id: string) => tasks.deleteCloud(String(id)))
  ipcMain.handle('tasks:clear', (_event, id: string) => tasks.clearCloudAndLocal(String(id)))
  ipcMain.handle('tasks:cleanCloudCache', () => tasks.cleanCloudCache())

  ipcMain.handle('tasks:openFolder', async (_event, id: string) => {
    const task = tasks.get(String(id))
    const error = await shell.openPath(task.localDir)
    if (error) throw new Error(error)
  })

  ipcMain.handle('tasks:remove', async (_event, id: string) => {
    tasks.remove(String(id))
  })

  ipcMain.handle('checkin:status', () => checkin.status())

  ipcMain.handle('checkin:now', (_event, params?: SignParams) => {
    return checkin.signNow(params)
  })

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    userData: app.getPath('userData'),
    platform: process.platform
  }))

  ipcMain.handle('app:openExternal', async (_event, url: string) => {
    const target = String(url || '')
    if (!/^https?:\/\//i.test(target)) throw new Error('仅允许打开 http/https 链接')
    await shell.openExternal(target)
  })

  ipcMain.handle('logs:list', () => logger.list())
  ipcMain.handle('logs:clear', () => {
    logger.clear()
  })
}
