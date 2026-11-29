import { app, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import WebTorrent, { type WebTorrentClient, type WebTorrentTorrent } from 'webtorrent'
import type { MagnetTask, MagnetTaskCreateInput, MagnetTaskStatus } from '../../shared/types'
import type { ConfigStore } from '../config'
import { logger } from '../logger'
import { buildMagnet } from './magnetParse'

interface TorrentManagerOptions {
  config: ConfigStore
  onUpdate: (task: MagnetTask) => void
  /** 任务活动状态变化（用于电源联动） */
  onActivityChange?: () => void
}

export interface MagnetActivity {
  active: boolean
  blocked: boolean
  completed: number
}

const ACTIVE_STATUSES: MagnetTaskStatus[] = ['queued', 'metadata', 'selecting', 'downloading']
const BLOCKED_STATUSES: MagnetTaskStatus[] = ['paused', 'failed']
const MAX_TASKS = 200

function sanitizeDirName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  const safe = cleaned || 'magnet'
  return safe.length > 80 ? safe.slice(0, 80) : safe
}

export class TorrentManager {
  private readonly config: ConfigStore
  private readonly onUpdate: (task: MagnetTask) => void
  private readonly onActivityChange?: () => void
  private readonly tasksFile: string
  private readonly tasks: MagnetTask[] = []
  private readonly torrents = new Map<string, WebTorrentTorrent>()
  private readonly lastEmit = new Map<string, number>()
  private readonly stallMarks = new Map<string, { downloaded: number; since: number }>()
  private client: WebTorrentClient | null = null
  private ticker: NodeJS.Timeout | null = null
  private persistTimer: NodeJS.Timeout | null = null
  private dirty = false
  /** 本次运行中真正下载完成的任务数（跨重启不复用），用于电源联动判断 */
  private completedThisSession = 0

  constructor(options: TorrentManagerOptions) {
    this.config = options.config
    this.onUpdate = options.onUpdate
    this.onActivityChange = options.onActivityChange
    this.tasksFile = path.join(app.getPath('userData'), 'magnet-tasks.json')
    this.load()
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.tasksFile)) return
      const parsed = JSON.parse(fs.readFileSync(this.tasksFile, 'utf8')) as MagnetTask[]
      if (!Array.isArray(parsed)) return
      for (const item of parsed) {
        if (!item || typeof item.id !== 'string' || !/^[a-f0-9]{40}$/i.test(item.hash ?? '')) continue
        const task: MagnetTask = {
          ...item,
          status: (ACTIVE_STATUSES as string[]).includes(item.status) ? 'paused' : item.status,
          error: (ACTIVE_STATUSES as string[]).includes(item.status)
            ? '客户端上次退出，任务已暂停，可点击继续'
            : item.error,
          files: Array.isArray(item.files) ? item.files : [],
          stalled: false,
          // 重启后不会自动重新做种，标记必须复位，避免界面显示「做种中」
          seed: false,
          speedBps: 0,
          uploadSpeedBps: 0,
          peers: 0
        }
        this.tasks.push(task)
      }
      this.pruneTasks()
      this.persistNow()
    } catch (error) {
      try {
        if (fs.existsSync(this.tasksFile)) {
          fs.copyFileSync(this.tasksFile, `${this.tasksFile}.corrupt-${Date.now()}.bak`)
        }
      } catch {
        // 备份失败不影响启动
      }
      logger.warn('磁力', `读取磁力任务失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 只清理已完成的旧记录；未完成或做种中的任务始终保留 */
  private pruneTasks(): void {
    if (this.tasks.length <= MAX_TASKS) return
    const protectedTasks = this.tasks.filter((task) => task.status !== 'completed' || task.seed)
    const completed = this.tasks
      .filter((task) => task.status === 'completed' && !task.seed)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const room = Math.max(0, MAX_TASKS - protectedTasks.length)
    const keepIds = new Set([...protectedTasks, ...completed.slice(0, room)].map((task) => task.id))
    const before = this.tasks.length
    for (let index = this.tasks.length - 1; index >= 0; index -= 1) {
      if (!keepIds.has(this.tasks[index].id)) this.tasks.splice(index, 1)
    }
    if (this.tasks.length !== before) {
      logger.info('磁力', `任务记录超过 ${MAX_TASKS} 条，已清理 ${before - this.tasks.length} 条已完成记录`)
    }
  }

  private persistNow(): void {
    try {
      fs.mkdirSync(path.dirname(this.tasksFile), { recursive: true })
      const tmp = `${this.tasksFile}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(this.tasks, null, 2), 'utf8')
      fs.renameSync(tmp, this.tasksFile)
    } catch (error) {
      logger.warn('磁力', `保存磁力任务失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private schedulePersist(): void {
    this.dirty = true
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      if (this.dirty) {
        this.dirty = false
        this.persistNow()
      }
    }, 1500)
  }

  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.persistNow()
  }

  private clone(task: MagnetTask): MagnetTask {
    return { ...task, files: task.files.map((file) => ({ ...file })) }
  }

  private emit(task: MagnetTask, force = false): void {
    task.updatedAt = new Date().toISOString()
    const now = Date.now()
    const last = this.lastEmit.get(task.id) ?? 0
    this.schedulePersist()
    if (!force && now - last < 500) return
    this.lastEmit.set(task.id, now)
    this.onUpdate(this.clone(task))
  }

  /** 只推送实时速度/peer 等易失数据，不触发落盘（做种可能持续数小时） */
  private emitLive(task: MagnetTask): void {
    task.updatedAt = new Date().toISOString()
    this.onUpdate(this.clone(task))
  }

  private ensureClient(): WebTorrentClient {
    if (this.client) return this.client
    const limitKb = this.config.get().magnet.uploadLimit
    this.client = new WebTorrent({
      utp: false,
      maxConns: 80,
      uploadLimit: limitKb > 0 ? limitKb * 1024 : -1
    })
    this.client.on('error', (error: Error) => logger.warn('磁力', `BT 引擎错误：${error.message}`))
    return this.client
  }

  /** 立即应用上传限速（KB/s，0 表示不限速） */
  setUploadLimit(limitKb: number): void {
    const value = Math.max(0, Math.round(Number(limitKb) || 0))
    if (!this.client) return
    this.client.throttleUpload(value > 0 ? value * 1024 : -1)
    logger.info('磁力', value > 0 ? `上传限速已设为 ${value} KB/s` : '上传限速已关闭')
  }

  private startTicker(): void {
    if (this.ticker) return
    this.ticker = setInterval(() => this.tick(), 1000)
  }

  private tick(): void {
    const now = Date.now()
    let active = 0
    for (const task of this.tasks) {
      const torrent = this.torrents.get(task.id)
      if (!torrent || torrent.destroyed) continue
      const downloading = task.status === 'downloading'
      const seeding = task.status === 'completed' && task.seed
      if (!downloading && !seeding && task.status !== 'metadata') continue
      active += 1
      task.peers = torrent.numPeers || 0
      task.speedBps = torrent.downloadSpeed || 0
      task.uploadSpeedBps = torrent.uploadSpeed || 0
      if (task.files.length && (downloading || seeding)) {
        const selected = task.files.filter((file) => file.selected)
        const totalSelected = selected.reduce((sum, file) => sum + file.length, 0)
        let downloadedSelected = 0
        for (const file of selected) {
          const tf = torrent.files[file.index]
          if (tf) downloadedSelected += tf.length * Math.min(1, Math.max(0, tf.progress ?? 0))
        }
        if (totalSelected > 0) {
          task.total = totalSelected
          task.downloaded = Math.round(downloadedSelected)
          task.progress = Math.min(1, downloadedSelected / totalSelected)
        }
      }
      if (downloading) {
        const mark = this.stallMarks.get(task.id)
        const progressed = !mark || task.downloaded > mark.downloaded || task.speedBps > 0
        if (progressed) {
          if (task.stalled) {
            task.stalled = false
            this.emit(task, true)
          }
          this.stallMarks.set(task.id, { downloaded: task.downloaded, since: now })
        } else if (mark && !task.stalled && now - mark.since >= 60000) {
          task.stalled = true
          this.emit(task, true)
          logger.warn('磁力', `任务长时间没有速度「${task.title}」，建议换一个资源`)
        }
      }
      // 下载、获取元数据、做种阶段都推送实时上下行速度和 peer 数
      if (downloading) this.emit(task)
      else this.emitLive(task)
    }
    if (!active && this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
  }

  private activityChanged(): void {
    this.onActivityChange?.()
  }

  getActivity(): MagnetActivity {
    return {
      active: this.tasks.some((task) => ACTIVE_STATUSES.includes(task.status)),
      blocked: this.tasks.some((task) => BLOCKED_STATUSES.includes(task.status)),
      // 只统计本次运行内完成的磁力任务，历史完成记录不能作为“本次有任务完成”的依据
      completed: this.completedThisSession
    }
  }

  list(): MagnetTask[] {
    return [...this.tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((task) => this.clone(task))
  }

  private get(id: string): MagnetTask {
    const task = this.tasks.find((item) => item.id === id)
    if (!task) throw new Error('磁力任务不存在')
    return task
  }

  private applySelection(task: MagnetTask, torrent: WebTorrentTorrent): void {
    for (const file of task.files) {
      const tf = torrent.files[file.index]
      if (!tf) continue
      if (file.selected) tf.select()
      else tf.deselect()
    }
  }

  private attach(task: MagnetTask, torrent: WebTorrentTorrent, mode: 'select' | 'auto'): void {
    const ready = (): void => {
      // 任务可能在等待元数据期间被删除
      if (!this.tasks.includes(task)) return
      if (!task.files.length) {
        task.files = torrent.files.map((file, index) => ({
          index,
          name: file.name,
          length: file.length,
          selected: true
        }))
        task.title = task.title || torrent.name
      }
      if (mode === 'auto' && task.status === 'paused') {
        // 用户暂停后才拿到元数据，不能自动恢复下载
        torrent.pause()
        this.emit(task, true)
        this.activityChanged()
        return
      }
      if (mode === 'select') {
        torrent.pause()
        for (const file of task.files) {
          const tf = torrent.files[file.index]
          if (tf) tf.deselect()
        }
        task.status = 'selecting'
        task.total = 0
        task.progress = 0
      } else {
        this.applySelection(task, torrent)
        torrent.resume()
        task.status = 'downloading'
        this.startTicker()
      }
      task.stalled = false
      this.stallMarks.delete(task.id)
      this.emit(task, true)
      this.activityChanged()
    }

    if (torrent.metadata) ready()
    else torrent.on('metadata', ready)

    torrent.on('error', (error: Error) => {
      task.status = 'failed'
      task.error = error.message
      task.speedBps = 0
      task.stalled = false
      this.stallMarks.delete(task.id)
      const current = this.torrents.get(task.id)
      if (current === torrent) {
        try {
          torrent.destroy()
        } catch {
          // 忽略销毁失败
        }
        this.torrents.delete(task.id)
      }
      this.emit(task, true)
      this.activityChanged()
      this.pumpQueue()
      logger.warn('磁力', `任务失败「${task.title}」：${error.message}`)
    })

    torrent.on('done', () => {
      if (task.status !== 'completed') this.completedThisSession += 1
      task.status = 'completed'
      task.progress = 1
      task.downloaded = task.total || task.downloaded
      task.speedBps = 0
      task.uploadSpeedBps = 0
      task.peers = 0
      task.stalled = false
      this.stallMarks.delete(task.id)
      this.emit(task, true)
      logger.info('磁力', `下载完成「${task.title}」`)
      if (!this.config.get().magnet.seedAfterComplete) {
        task.seed = false
        try {
          torrent.destroy()
        } catch {
          // 忽略销毁失败
        }
        this.torrents.delete(task.id)
      } else {
        task.seed = true
      }
      this.activityChanged()
      this.pumpQueue()
    })
  }

  create(input: MagnetTaskCreateInput): MagnetTask {
    const hash = String(input.hash || '').trim().toLowerCase()
    if (!/^[a-f0-9]{40}$/.test(hash)) throw new Error('磁力哈希格式不正确')
    const existing = this.tasks.find((task) => task.hash === hash && task.status !== 'canceled')
    if (existing) return this.clone(existing)

    const title = (input.title || hash).trim()
    const cfg = this.config.get().magnet
    const dir = path.join(cfg.dir, sanitizeDirName(title))
    const task: MagnetTask = {
      id: randomUUID(),
      title,
      hash,
      magnet: input.magnet?.trim() || buildMagnet(hash, title),
      dir,
      status: 'metadata',
      progress: 0,
      downloaded: 0,
      total: 0,
      speedBps: 0,
      uploadSpeedBps: 0,
      peers: 0,
      seed: false,
      files: [],
      stalled: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
    this.tasks.push(task)
    this.pruneTasks()
    this.emit(task, true)
    this.begin(task, 'select')
    this.activityChanged()
    return this.clone(task)
  }

  private begin(task: MagnetTask, mode: 'select' | 'auto'): void {
    let torrent: WebTorrentTorrent
    try {
      torrent = this.ensureClient().add(task.magnet, { path: task.dir })
    } catch (error) {
      // BT 引擎初始化失败或磁力链接无效时，任务必须落到失败状态，不能永远停在「获取元数据」
      task.status = 'failed'
      task.error = `无法创建磁力任务：${error instanceof Error ? error.message : String(error)}`
      task.stalled = false
      this.stallMarks.delete(task.id)
      this.emit(task, true)
      this.activityChanged()
      return
    }
    this.torrents.set(task.id, torrent)
    this.startTicker()
    const timer = setTimeout(() => {
      if (!torrent.metadata) {
        task.status = 'failed'
        task.error = '无法获取元数据：该磁力可能已失效或没有 peer，建议换一个资源'
        task.stalled = false
        this.stallMarks.delete(task.id)
        this.emit(task, true)
        this.activityChanged()
        try {
          torrent.destroy()
        } catch {
          // 忽略
        }
        this.torrents.delete(task.id)
        this.pumpQueue()
      }
    }, 45000)
    torrent.on('metadata', () => clearTimeout(timer))
    torrent.on('error', () => clearTimeout(timer))
    this.attach(task, torrent, mode)
  }

  private countActive(): number {
    return this.tasks.filter((task) => task.status === 'downloading').length
  }

  start(id: string, files?: number[]): MagnetTask {
    const task = this.get(id)
    if (!['selecting', 'paused', 'queued', 'failed'].includes(task.status)) {
      throw new Error('当前状态无法开始下载')
    }
    if (files && files.length) {
      const picked = new Set(files)
      task.files.forEach((file) => {
        file.selected = picked.has(file.index)
      })
      if (!task.files.some((file) => file.selected)) throw new Error('请至少选择一个文件')
    }
    const torrent = this.torrents.get(task.id)
    if (torrent) this.applySelection(task, torrent)
    task.error = undefined
    task.stalled = false
    this.stallMarks.delete(task.id)
    const max = this.config.get().magnet.maxConcurrent
    if (this.countActive() >= max) {
      task.status = 'queued'
      this.emit(task, true)
      return this.clone(task)
    }
    task.status = 'downloading'
    this.emit(task, true)
    if (torrent) {
      torrent.resume()
      this.startTicker()
    } else {
      this.begin(task, 'auto')
    }
    this.activityChanged()
    return this.clone(task)
  }

  pause(id: string): MagnetTask {
    const task = this.get(id)
    if (!['downloading', 'queued', 'metadata'].includes(task.status)) throw new Error('当前状态无法暂停')
    this.torrents.get(task.id)?.pause()
    task.status = 'paused'
    task.speedBps = 0
    task.uploadSpeedBps = 0
    task.stalled = false
    this.stallMarks.delete(task.id)
    this.emit(task, true)
    this.activityChanged()
    this.pumpQueue()
    return this.clone(task)
  }

  resume(id: string): MagnetTask {
    const task = this.get(id)
    if (!['paused', 'failed'].includes(task.status)) throw new Error('当前状态无法继续')
    // 统一走 start()，确保恢复任务同样遵守 maxConcurrent 并发上限
    return this.start(id)
  }

  /** 手动停止做种：保留任务记录与已下载文件，只释放 torrent */
  stopSeed(id: string): MagnetTask {
    const task = this.get(id)
    if (task.status !== 'completed' || !task.seed) throw new Error('任务当前未在做种')
    const torrent = this.torrents.get(id)
    if (torrent) {
      try {
        torrent.destroy()
      } catch {
        // 忽略销毁失败
      }
      this.torrents.delete(id)
    }
    task.seed = false
    task.speedBps = 0
    task.uploadSpeedBps = 0
    task.peers = 0
    this.emit(task, true)
    this.activityChanged()
    this.pumpQueue()
    logger.info('磁力', `已停止做种「${task.title}」`)
    return this.clone(task)
  }

  private pumpQueue(): void {
    const max = this.config.get().magnet.maxConcurrent
    let changed = false
    while (this.countActive() < max) {
      const next = this.tasks.find((task) => task.status === 'queued')
      if (!next) break
      changed = true
      next.status = 'downloading'
      next.stalled = false
      this.stallMarks.delete(next.id)
      this.emit(next, true)
      const torrent = this.torrents.get(next.id)
      if (torrent) {
        torrent.resume()
        this.startTicker()
      } else {
        this.begin(next, 'auto')
      }
    }
    if (changed) this.activityChanged()
  }

  async remove(id: string, deleteFiles = false): Promise<void> {
    const index = this.tasks.findIndex((task) => task.id === id)
    if (index < 0) throw new Error('磁力任务不存在')
    const task = this.tasks[index]
    const torrent = this.torrents.get(id)
    if (torrent) {
      try {
        torrent.destroy()
      } catch {
        // 忽略
      }
      this.torrents.delete(id)
    }
    if (deleteFiles) {
      try {
        fs.rmSync(task.dir, { recursive: true, force: true })
      } catch (error) {
        logger.warn('磁力', `删除文件失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    this.tasks.splice(index, 1)
    this.stallMarks.delete(id)
    this.persistNow()
    this.activityChanged()
    this.pumpQueue()
  }

  async openFolder(id: string): Promise<void> {
    const task = this.get(id)
    fs.mkdirSync(task.dir, { recursive: true })
    const error = await shell.openPath(task.dir)
    if (error) throw new Error(`打开目录失败：${error}`)
  }

  destroy(): void {
    if (this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
    }
    for (const torrent of this.torrents.values()) {
      try {
        torrent.destroy()
      } catch {
        // 忽略
      }
    }
    this.torrents.clear()
    if (this.client) {
      try {
        this.client.destroy()
      } catch {
        // 忽略
      }
      this.client = null
    }
    this.flush()
  }
}

