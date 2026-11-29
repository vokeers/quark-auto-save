import { app, BrowserWindow, Menu, Notification, Tray, nativeImage, shell } from 'electron'
import path from 'node:path'
import { ConfigStore } from './config'
import { logger } from './logger'
import { CheckinService } from './services/checkin'
import { TaskManager } from './services/taskManager'
import { MagnetSite } from './services/magnetSite'
import { TorrentManager } from './services/torrentManager'
import { QuarkClient } from './services/quark'
import { registerIpc, setIpcWindow } from './ipc'

const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let signing = false
let autoSignTimer: NodeJS.Timeout | null = null
let config: ConfigStore
let checkin: CheckinService
let tasks: TaskManager
let magnet: MagnetSite
let torrents: TorrentManager

function resourcePath(name: string): string {
  if (app.isPackaged) return path.join(process.resourcesPath, name)
  return path.join(__dirname, '../../build', name)
}

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

function showWindow(): void {
  // 窗口被销毁（崩溃/强制关闭）后，托盘仍应能重新创建主窗口
  if (!mainWindow) createWindow()
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function notify(title: string, body: string): void {
  try {
    if (Notification.isSupported()) new Notification({ title, body, silent: false }).show()
  } catch {
    // 通知失败不影响主流程
  }
}

async function runAutoSign(reason: string): Promise<void> {
  if (signing) return
  if (!checkin.shouldAutoSign() || !checkin.dueByTime()) return
  signing = true
  try {
    logger.info('签到', `触发自动签到（${reason}）`)
    await checkin.signNow()
  } catch (error) {
    logger.warn('签到', `自动签到异常：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    signing = false
  }
}

async function signManually(): Promise<void> {
  if (signing) {
    notify('QuarkPilot', '正在签到，请稍候')
    return
  }
  signing = true
  try {
    const result = await checkin.signNow()
    if (!result.success) notify('夸克签到', result.message)
  } catch (error) {
    notify('夸克签到失败', error instanceof Error ? error.message : String(error))
  } finally {
    signing = false
  }
}

async function refreshAccountInfo(): Promise<void> {
  const cookie = config.get().account.cookie
  if (!cookie) return
  try {
    const client = new QuarkClient(cookie)
    const info = await client.accountInfo()
    const member = await client.memberInfo().catch(() => null)
    const existing = config.get().account
    config.setAccountInfo(
      info.nickname,
      member?.memberType || existing.memberType,
      member?.totalCapacity ?? existing.totalCapacity,
      member?.useCapacity ?? existing.useCapacity
    )
    sendToRenderer('account:update', config.publicConfig().account)
    logger.info('账号', `账号信息已刷新：${info.nickname}（${member?.memberType || '类型未知'}）`)
  } catch (error) {
    logger.warn('账号', `账号信息刷新失败：${error instanceof Error ? error.message : String(error)}`)
  }
}

function createTray(): void {
  const image = nativeImage.createFromPath(resourcePath('tray.png'))
  tray = new Tray(image.isEmpty() ? nativeImage.createFromPath(resourcePath('icon.png')) : image)
  tray.setToolTip('QuarkPilot · 夸克资源助手')
  const menu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: showWindow },
    { label: '立即签到', click: () => void signManually() },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        isQuitting = true
        app.quit()
      }
    }
  ])
  tray.setContextMenu(menu)
  tray.on('click', showWindow)
}

function createWindow(): void {
  const hidden = process.argv.includes('--hidden')
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    title: 'QuarkPilot · 夸克资源助手',
    icon: resourcePath('icon.png'),
    backgroundColor: '#0b1220',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  setIpcWindow(mainWindow)

  mainWindow.once('ready-to-show', () => {
    if (!hidden) mainWindow?.show()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() || ''
    if (url !== current) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    }
  })

  mainWindow.on('close', (event) => {
    if (!isQuitting && config.get().app.minimizeToTray) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    setIpcWindow(null)
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

function setupAutoSign(): void {
  setTimeout(() => {
    void runAutoSign('应用启动')
  }, 4500)

  autoSignTimer = setInterval(() => {
    void runAutoSign('定时检查')
  }, 10 * 60 * 1000)
}

app.whenReady().then(() => {
  logger.init()
  logger.subscribe((line) => sendToRenderer('log:line', line))
  logger.info('应用', `QuarkPilot ${app.getVersion()} 启动`)

  config = new ConfigStore()
  checkin = new CheckinService(config)
  tasks = new TaskManager({
    config,
    onUpdate: (task) => sendToRenderer('task:update', task),
    onShutdown: (state) => sendToRenderer('app:shutdown', state),
    getExternalActivity: () => torrents?.getActivity() ?? { active: false, blocked: false, completed: 0 },
    onFinished: (task) => {
      if (task.status === 'completed') {
        const noFiles = Boolean(task.message?.includes('没有可下载文件'))
        notify(noFiles ? '任务结束' : '下载完成', `${task.title}\n${task.message || '云端缓存已清理'}`)
      } else if (task.status === 'partial') {
        notify('部分文件失败', `${task.title}\n${task.message || ''}`)
      } else if (task.status === 'failed') {
        notify('任务失败', `${task.title}\n${task.error || task.message || ''}`)
      }
    }
  })

  checkin.onResult = (result) => {
    sendToRenderer('checkin:result', result)
    notify(result.success ? '夸克签到' : '夸克签到失败', result.message)
    logger.info('签到', result.message)
  }

  magnet = new MagnetSite(config)
  torrents = new TorrentManager({
    config,
    onUpdate: (task) => sendToRenderer('magnet:task', task),
    onActivityChange: () => tasks.pokePowerCheck()
  })

  if (app.isPackaged) {
    app.setLoginItemSettings({
      openAtLogin: config.get().app.autoLaunch,
      args: ['--hidden']
    })
  }

  createWindow()
  createTray()
  registerIpc({ config, checkin, tasks, magnet, torrents })
  setupAutoSign()
  setTimeout(() => {
    void refreshAccountInfo()
  }, 2000)

  app.on('second-instance', () => {
    showWindow()
  })

  app.on('activate', () => {
    if (!mainWindow) createWindow()
    showWindow()
  })
})

app.on('before-quit', () => {
  isQuitting = true
  if (autoSignTimer) clearInterval(autoSignTimer)
  tasks?.flush()
  torrents?.destroy()
  config?.save()
})

app.on('window-all-closed', () => {
  if (!config?.get().app.minimizeToTray) {
    app.quit()
  }
})
