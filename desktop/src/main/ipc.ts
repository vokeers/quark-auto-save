import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type { ConfigStore } from './config'
import type { CheckinService } from './services/checkin'
import type { TaskManager } from './services/taskManager'
import { PanHubClient } from './services/panhub'
import { QuarkClient } from './services/quark'
import { logger } from './logger'
import type { ConfigPatch, ShareItem, SignParams, TaskCreateInput } from '../shared/types'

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
}): void {
  const { config, checkin, tasks } = options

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
    return updated
  })

  ipcMain.handle('system:shutdownState', () => tasks.getShutdownState())
  ipcMain.handle('system:cancelShutdown', () => {
    tasks.cancelShutdown('用户取消电源操作')
  })

  ipcMain.handle('config:chooseFolder', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择下载目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    return result.filePaths[0]
  })

  ipcMain.handle('config:openUserData', async () => {
    await shell.openPath(app.getPath('userData'))
  })

  ipcMain.handle('account:verify', async (_event, cookie?: string) => {
    const input = typeof cookie === 'string' ? cookie.trim() : ''
    const cookieValue = input || config.get().account.cookie
    if (!cookieValue) throw new Error('请粘贴夸克 CK')
    const client = new QuarkClient(cookieValue)
    const info = await client.accountInfo()
    const member = await client.memberInfo().catch(() => null)
    if (input) config.patch({ account: { cookie: input } })
    config.setAccountInfo(
      info.nickname,
      member?.memberType || config.get().account.memberType,
      member?.totalCapacity || 0,
      member?.useCapacity || 0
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
  ipcMain.handle('tasks:setConnections', (_event, id: string, connections: number) =>
    tasks.adjustConnections(String(id), Number(connections))
  )
  ipcMain.handle('tasks:deleteCloud', (_event, id: string) => tasks.deleteCloud(String(id)))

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

  ipcMain.handle('app:setAutoLaunch', (_event, enabled: boolean) => {
    const value = Boolean(enabled)
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: value, args: ['--hidden'] })
    }
    config.patch({ app: { autoLaunch: value } })
    return app.isPackaged ? app.getLoginItemSettings().openAtLogin : value
  })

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
