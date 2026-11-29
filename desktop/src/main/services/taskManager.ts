import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type {
  CloudCleanupResult,
  PowerAction,
  ShutdownState,
  Task,
  TaskClearResult,
  TaskCreateInput,
  TaskFile,
  TaskStatus
} from '../../shared/types'
import type { ConfigStore } from '../config'
import { logger } from '../logger'
import { QuarkClient, type QuarkFileItem } from './quark'
import { downloadFile } from './downloader'
import {
  ACTIVE_STATUS_SET,
  buildPowerPlan,
  evaluateShutdown,
  FINISHED_STATUS_SET,
  powerActionLabel,
  type ExternalActivity
} from './shutdownPolicy'

interface TaskManagerOptions {
  config: ConfigStore
  onUpdate: (task: Task) => void
  onFinished?: (task: Task) => void
  onShutdown?: (state: ShutdownState | null) => void
  /** 磁力等其他来源的任务活动快照，参与电源联动判断 */
  getExternalActivity?: () => ExternalActivity
}

interface FlattenedFile {
  fid: string
  name: string
  relativePath: string
  size: number
}

const MAX_FILES = 5000
const MAX_DEPTH = 24
const MAX_TASKS = 200
const CACHE_ROOT_PATH = '/QuarkPilot缓存'
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
/** 允许「清空云端和本地」的状态：运行中的任务必须先暂停或结束 */
const CLEARABLE_STATUSES: TaskStatus[] = ['paused', 'downloaded', 'completed', 'partial', 'failed', 'canceled']
const CLEARABLE_STATUS_SET = new Set<TaskStatus>(CLEARABLE_STATUSES)

function sanitizeName(name: string): string {
  let value = name
    .replace(/[\\/:*?"<>|\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
  if (!value) value = '未命名'
  if (WINDOWS_RESERVED.test(value)) value = `_${value}`
  return value.slice(0, 120)
}

function timestampForDir(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isStopped(task: Task): boolean {
  return task.status === 'paused' || task.status === 'canceled'
}

function uniqueDir(base: string): string {
  if (!fs.existsSync(base)) return base
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base} (${index})`
    if (!fs.existsSync(candidate)) return candidate
  }
  return `${base}-${Date.now()}`
}

function localPathFor(root: string, relativePath: string): string {
  const segments = relativePath
    .split('/')
    .map((segment) => sanitizeName(segment))
    .filter(Boolean)
  let full = path.join(root, ...segments)
  if (full.length > 240) {
    const ext = path.extname(full)
    const dir = path.dirname(full)
    const base = path.basename(full, ext)
    const room = Math.max(12, 240 - dir.length - ext.length - 1)
    full = path.join(dir, `${base.slice(0, room)}${ext}`)
  }
  return full
}

export class TaskManager {
  private readonly config: ConfigStore
  private readonly onUpdate: (task: Task) => void
  private readonly onFinished?: (task: Task) => void
  private readonly onShutdown?: (state: ShutdownState | null) => void
  private readonly getExternalActivity?: () => ExternalActivity
  private readonly tasksFile: string
  private readonly tasks: Task[] = []
  private readonly controllers = new Map<string, AbortController>()
  private readonly running = new Set<string>()
  private readonly speeds = new Map<string, Map<string, number>>()
  private readonly autoSwitches = new Map<string, number>()
  private readonly lastEmit = new Map<string, number>()
  private persistTimer: NodeJS.Timeout | null = null
  private shutdownAt = 0
  private shutdownCheckTimer: NodeJS.Timeout | null = null
  private powerTimer: NodeJS.Timeout | null = null
  private scheduledAction: PowerAction | null = null
  private finishedThisSession = 0
  private readonly finishedTasks = new Set<string>()

  constructor(options: TaskManagerOptions) {
    this.config = options.config
    this.onUpdate = options.onUpdate
    this.onFinished = options.onFinished
    this.onShutdown = options.onShutdown
    this.getExternalActivity = options.getExternalActivity
    this.tasksFile = path.join(app.getPath('userData'), 'tasks.json')
    this.load()
  }

  /** 当前待执行的电源操作计划 */
  getShutdownState(): ShutdownState | null {
    return this.shutdownAt ? { executeAt: this.shutdownAt, action: this.scheduledAction ?? 'shutdown' } : null
  }

  /** 取消已计划的电源操作（同时撤销 Windows 的关机倒计时） */
  cancelShutdown(reason?: string): void {
    if (this.shutdownCheckTimer) {
      clearTimeout(this.shutdownCheckTimer)
      this.shutdownCheckTimer = null
    }
    if (this.powerTimer) {
      clearTimeout(this.powerTimer)
      this.powerTimer = null
    }
    if (!this.shutdownAt) return
    const action = this.scheduledAction
    this.shutdownAt = 0
    this.scheduledAction = null
    if (action === 'shutdown' && process.platform === 'win32') {
      try {
        const child = spawn('shutdown', ['/a'], { windowsHide: true })
        child.on('error', () => undefined)
      } catch {
        // 忽略取消失败
      }
    }
    this.onShutdown?.(null)
    logger.info('系统', reason || '已取消电源操作')
  }

  /** 原生关机倒计时结束后清理界面状态，避免命令未生效时提示条一直悬挂 */
  private scheduleNativeStateCleanup(delaySeconds: number): void {
    if (this.powerTimer) clearTimeout(this.powerTimer)
    this.powerTimer = setTimeout(() => {
      this.powerTimer = null
      if (!this.shutdownAt) return
      this.shutdownAt = 0
      this.scheduledAction = null
      this.onShutdown?.(null)
    }, Math.max(1000, (delaySeconds + 5) * 1000))
  }

  /** 供其他下载来源（磁力）在状态变化时触发一次电源检查 */
  pokePowerCheck(): void {
    if (!this.config.get().download.shutdownOnComplete) return
    if (this.shutdownAt) {
      // 倒计时期间开始新的磁力任务时，与夸克任务保持一致：撤销电源操作
      if (this.getExternalActivity?.().active) {
        this.cancelShutdown('检测到新的下载任务，已取消电源操作')
      }
      return
    }
    this.maybeScheduleShutdown()
  }

  private noteStatusChange(task: Task): void {
    if (ACTIVE_STATUS_SET.has(task.status)) {
      if (this.shutdownAt) this.cancelShutdown('检测到新的下载任务，已取消电源操作')
      return
    }
    if (!FINISHED_STATUS_SET.has(task.status)) return
    // 只有成功完成的任务才算「本次运行有任务完成」，失败/取消不应授权电源操作
    if (task.status === 'completed' && !this.finishedTasks.has(task.id)) {
      this.finishedTasks.add(task.id)
      this.finishedThisSession += 1
    }
    this.maybeScheduleShutdown()
  }

  private maybeScheduleShutdown(): void {
    const cfg = this.config.get().download
    if (!cfg.shutdownOnComplete || this.shutdownAt || this.shutdownCheckTimer) return
    // 等其它任务状态落定再判断
    this.shutdownCheckTimer = setTimeout(() => {
      this.shutdownCheckTimer = null
      this.applyShutdownCheck()
    }, 2000)
  }

  private applyShutdownCheck(): void {
    const cfg = this.config.get().download
    if (!cfg.shutdownOnComplete || this.shutdownAt) return
    const decision = evaluateShutdown(this.tasks, {
      enabled: cfg.shutdownOnComplete,
      finishedThisSession: this.finishedThisSession,
      external: this.getExternalActivity?.()
    })
    if (decision === 'blocked') {
      const blocked = this.tasks.filter((task) => task.status === 'paused' || task.status === 'partial' || task.status === 'failed')
      logger.warn('系统', `还有 ${blocked.length} 个任务未成功（暂停/失败），已跳过电源操作`)
      return
    }
    if (decision !== 'ok') return

    const action = cfg.powerAction
    const label = powerActionLabel(action)
    const delay = Math.max(0, Math.min(3600, Math.round(cfg.shutdownDelay)))
    if (process.platform !== 'win32') {
      logger.warn('系统', '电源操作仅支持 Windows，已跳过')
      return
    }
    const plan = buildPowerPlan(action, delay)

    if (plan.nativeDelay) {
      this.shutdownAt = Date.now() + delay * 1000
      this.scheduledAction = action
      if (process.env.QUARKPILOT_POWER_DRYRUN === '1') {
        logger.info('系统', `[dry-run] 将执行 ${plan.command} ${plan.args.join(' ')}`)
        this.onShutdown?.(this.getShutdownState())
        this.scheduleNativeStateCleanup(delay)
        logger.info('系统', `全部任务已完成，${delay} 秒后${label}（dry-run 未实际执行）`)
        return
      }
      try {
        const child = spawn(plan.command, plan.args, { windowsHide: true })
        child.on('error', (error) => {
          this.shutdownAt = 0
          this.scheduledAction = null
          this.onShutdown?.(null)
          logger.warn('系统', `调用${label}命令失败：${error.message}`)
        })
        child.on('close', (code) => {
          if (!code) return
          logger.warn('系统', `${label}命令返回 ${code}，可能未生效${action === 'hibernate' ? '（休眠需先执行 powercfg /hibernate on 启用）' : ''}`)
        })
      } catch (error) {
        this.shutdownAt = 0
        this.scheduledAction = null
        this.onShutdown?.(null)
        logger.warn('系统', `调用${label}命令失败：${error instanceof Error ? error.message : String(error)}`)
        return
      }
      this.onShutdown?.(this.getShutdownState())
      this.scheduleNativeStateCleanup(delay)
      logger.info('系统', `全部任务已完成，${delay} 秒后${label}（可在界面取消）`)
      return
    }

    // 睡眠 / 休眠：应用内倒计时，到点再执行系统命令
    const fire = (): void => {
      this.powerTimer = null
      this.shutdownAt = 0
      this.scheduledAction = null
      this.onShutdown?.(null)
      if (process.env.QUARKPILOT_POWER_DRYRUN === '1') {
        logger.info('系统', `[dry-run] 将执行 ${plan.command} ${plan.args.join(' ')}`)
        return
      }
      try {
        const child = spawn(plan.command, plan.args, { windowsHide: true })
        child.on('error', (error) => logger.warn('系统', `执行${label}失败：${error.message}`))
        child.on('close', (code) => {
          if (code) {
            logger.warn('系统', `${label}命令返回 ${code}，可能未生效${action === 'hibernate' ? '（休眠需先执行 powercfg /hibernate on 启用）' : ''}`)
          } else {
            logger.info('系统', `全部任务已完成，已执行${label}`)
          }
        })
      } catch (error) {
        logger.warn('系统', `执行${label}失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }

    if (delay === 0) {
      fire()
      return
    }
    this.shutdownAt = Date.now() + delay * 1000
    this.scheduledAction = action
    this.powerTimer = setTimeout(fire, delay * 1000)
    this.onShutdown?.(this.getShutdownState())
    logger.info('系统', `全部任务已完成，${delay} 秒后${label}（可在界面取消）`)
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.tasksFile)) return
      const parsed = JSON.parse(fs.readFileSync(this.tasksFile, 'utf8')) as Task[]
      if (!Array.isArray(parsed)) return
      const valid = parsed.filter((item) => item && typeof item.id === 'string')
      if (parsed.length > 0 && valid.length === 0) {
        const backup = `${this.tasksFile}.corrupt-${Date.now()}.bak`
        fs.copyFileSync(this.tasksFile, backup)
        logger.warn('任务', `任务记录格式异常，已备份到 ${backup}`)
        return
      }
      for (const item of valid) {
        if (!item || typeof item.id !== 'string') continue
        const task: Task = {
          ...item,
          selected: Array.isArray(item.selected) ? item.selected : [],
          files: Array.isArray(item.files) ? item.files : [],
          totalBytes: Number(item.totalBytes) || 0,
          downloadedBytes: Number(item.downloadedBytes) || 0,
          speedBps: 0,
          deleteMode: item.deleteMode === 'permanent' ? 'permanent' : 'recycle'
        }
        if (['created', 'saving', 'listing', 'downloading', 'deleting'].includes(task.status)) {
          task.status = 'paused'
          task.message = '客户端上次退出，任务已暂停，可继续下载'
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
      logger.warn('任务', `读取任务记录失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 只清理已完成的旧记录；暂停/失败等未完成任务始终保留 */
  private pruneTasks(): void {
    if (this.tasks.length <= MAX_TASKS) return
    const protectedTasks = this.tasks.filter((task) => task.status !== 'completed')
    const completed = this.tasks
      .filter((task) => task.status === 'completed')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const room = Math.max(0, MAX_TASKS - protectedTasks.length)
    const keepIds = new Set([...protectedTasks, ...completed.slice(0, room)].map((task) => task.id))
    const before = this.tasks.length
    for (let index = this.tasks.length - 1; index >= 0; index -= 1) {
      if (!keepIds.has(this.tasks[index].id)) this.tasks.splice(index, 1)
    }
    if (this.tasks.length !== before) {
      logger.info('任务', `任务记录超过 ${MAX_TASKS} 条，已清理 ${before - this.tasks.length} 条已完成记录`)
    }
  }

  private persistNow(): void {
    try {
      fs.mkdirSync(path.dirname(this.tasksFile), { recursive: true })
      const tmp = `${this.tasksFile}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(this.tasks, null, 2), 'utf8')
      fs.renameSync(tmp, this.tasksFile)
    } catch (error) {
      logger.warn('任务', `保存任务记录失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.persistNow()
    }, 500)
  }

  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    this.persistNow()
  }

  private clone(task: Task): Task {
    return {
      ...task,
      selected: task.selected.map((item) => ({ ...item })),
      files: task.files.map((file) => ({ ...file }))
    }
  }

  private emit(task: Task, force = false): void {
    task.updatedAt = new Date().toISOString()
    this.noteStatusChange(task)
    const now = Date.now()
    const last = this.lastEmit.get(task.id) ?? 0
    if (!force && now - last < 350) {
      this.schedulePersist()
      return
    }
    this.lastEmit.set(task.id, now)
    this.onUpdate(this.clone(task))
    this.schedulePersist()
  }

  list(): Task[] {
    return [...this.tasks]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((task) => this.clone(task))
  }

  get(id: string): Task {
    const task = this.tasks.find((item) => item.id === id)
    if (!task) throw new Error('任务不存在')
    return task
  }

  create(input: TaskCreateInput): Task {
    const runtime = this.config.get()
    if (!runtime.account.cookie) throw new Error('请先在「账号与签到」中配置夸克 CK')
    if (!input.selected.length) throw new Error('请至少选择一个文件或文件夹')

    const id = randomUUID()
    const rawTitle = input.title || input.selected[0]?.name || input.keyword || '未命名资源'
    const safeTitle = sanitizeName(rawTitle).slice(0, 80) || `任务-${id.slice(0, 6)}`
    const localDir = uniqueDir(path.join(runtime.download.root, safeTitle))
    fs.mkdirSync(localDir, { recursive: true })

    const pwdId = QuarkClient.parseShareUrl(input.shareUrl).pwdId
    const now = new Date().toISOString()
    const task: Task = {
      id,
      title: safeTitle,
      keyword: input.keyword,
      shareUrl: input.shareUrl,
      passcode: input.passcode,
      pwdId,
      shareStoken: input.shareStoken || '',
      selected: input.selected.map((item) => ({ ...item })),
      cloudDirPath: `/QuarkPilot缓存/${timestampForDir()}-${safeTitle}`,
      localDir,
      localRoot: runtime.download.root,
      status: 'created',
      message: '任务已创建',
      createdAt: now,
      updatedAt: now,
      files: [],
      totalBytes: 0,
      downloadedBytes: 0,
      speedBps: 0,
      deleteMode: runtime.download.deleteMode
    }

    this.tasks.push(task)
    this.pruneTasks()
    this.emit(task, true)
    logger.info('任务', `创建任务「${task.title}」，目标目录 ${task.localDir}`)
    void this.run(task)
    return this.clone(task)
  }

  private async run(task: Task): Promise<void> {
    if (this.running.has(task.id)) return
    this.running.add(task.id)
    const client = new QuarkClient(this.config.get().account.cookie)
    try {
      if (task.status === 'canceled') return

      if (!task.cloudDirFid) {
        task.status = 'saving'
        task.message = '正在创建云端缓存目录'
        this.emit(task, true)
        task.cloudDirFid = await client.ensureDir(task.cloudDirPath)
      }

      if (isStopped(task)) return

      let existing: QuarkFileItem[] = []
      try {
        existing = await client.listDir(task.cloudDirFid)
      } catch {
        existing = []
      }

      if (!existing.length) {
        task.status = 'saving'
        task.message = '正在转存文件到云端缓存'
        this.emit(task, true)
        await this.saveSelected(client, task)
      }

      if (isStopped(task)) return

      task.status = 'listing'
      task.message = '正在读取云端文件列表'
      this.emit(task, true)
      const flattened = await this.flattenDir(client, task.cloudDirFid, '')
      // 列目录期间用户可能已暂停/取消，不能再继续进入下载阶段
      if (isStopped(task)) return
      if (!flattened.length) {
        task.status = 'deleting'
        task.totalBytes = 0
        task.files = []
        task.message = '所选内容没有可下载文件（可能是空文件夹），正在清理云端缓存'
        this.emit(task, true)
        try {
          if (task.cloudDirFid) await client.deleteCloudDir(task.cloudDirFid, task.deleteMode === 'permanent')
          task.cloudDirFid = undefined
          task.message = '所选内容没有可下载文件（可能是空文件夹），云端缓存已清理'
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          task.message = `所选内容没有可下载文件，但云端缓存清理失败：${message}`
        }
        task.status = 'completed'
        task.speedBps = 0
        this.emit(task, true)
        logger.info('任务', `任务「${task.title}」没有可下载文件，已结束`)
        this.onFinished?.(this.clone(task))
        return
      }

      task.files = flattened.map((file) => ({
        fid: file.fid,
        name: file.name,
        relativePath: file.relativePath,
        size: file.size,
        downloaded: 0,
        status: 'pending',
        localPath: localPathFor(task.localDir, file.relativePath)
      }))
      task.totalBytes = task.files.reduce((sum, file) => sum + Math.max(0, file.size), 0)
      task.downloadedBytes = 0
      task.message = `准备下载 ${task.files.length} 个文件（${formatBytes(task.totalBytes)}）`
      this.emit(task, true)

      await this.startDownloads(task, client)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (task.status === 'canceled') {
        logger.info('任务', `任务「${task.title}」已取消`)
      } else if (task.status === 'paused') {
        logger.info('任务', `任务「${task.title}」已暂停`)
      } else {
        task.status = 'failed'
        task.error = message
        task.message = `失败：${message}`
        task.speedBps = 0
        this.emit(task, true)
        logger.error('任务', `任务「${task.title}」失败：${message}`)
        this.onFinished?.(this.clone(task))
      }
    } finally {
      this.running.delete(task.id)
      this.controllers.delete(task.id)
      this.speeds.delete(task.id)
    }
  }

  private async saveSelected(client: QuarkClient, task: Task): Promise<void> {
    const selected = task.selected
    if (!selected.length) throw new Error('没有可转存的文件')

    let stoken = task.shareStoken || ''
    let tokenMap = new Map(selected.map((item) => [item.fid, item.shareFidToken]))
    if (!stoken) {
      stoken = (await client.shareToken(task.pwdId, task.passcode)).stoken
      tokenMap = await this.refreshShareTokens(client, task, stoken)
    }

    try {
      await this.saveBatches(client, task, stoken, tokenMap)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/token|stoken|分享|失效|校验/i.test(message)) throw error
      logger.warn('任务', `分享令牌可能已过期，重新获取：${message}`)
      stoken = (await client.shareToken(task.pwdId, task.passcode)).stoken
      tokenMap = await this.refreshShareTokens(client, task, stoken)
      if (!tokenMap.size) throw new Error('分享链接已失效或文件已删除，请重新搜索')
      await this.saveBatches(client, task, stoken, tokenMap)
    }

    task.shareStoken = stoken
    await sleep(400)
  }

  private async saveBatches(
    client: QuarkClient,
    task: Task,
    stoken: string,
    tokenMap: Map<string, string>
  ): Promise<void> {
    const selected = task.selected
    const missing = selected.filter((item) => !tokenMap.get(item.fid))
    if (missing.length) throw new Error(`分享文件令牌缺失（${missing[0].name}），请重新打开分享`)

    for (let index = 0; index < selected.length; index += 100) {
      const batch = selected.slice(index, index + 100)
      const saved = await client.saveShare({
        fidList: batch.map((item) => item.fid),
        fidTokenList: batch.map((item) => tokenMap.get(item.fid)!),
        toPdirFid: task.cloudDirFid!,
        pwdId: task.pwdId,
        stoken
      })
      const result = await client.queryTask(saved.task_id)
      const topFids = result.save_as?.save_as_top_fids ?? []
      logger.info('任务', `已转存 ${batch.length} 项到「${task.cloudDirPath}」，返回 ${topFids.length} 个 fid`)
    }
  }

  private async refreshShareTokens(
    client: QuarkClient,
    task: Task,
    stoken: string
  ): Promise<Map<string, string>> {
    const wanted = new Set(task.selected.map((item) => item.fid))
    const map = new Map<string, string>()

    const visit = async (pdirFid: string, depth: number): Promise<void> => {
      if (depth > 10 || map.size >= wanted.size) return
      const items = await client.shareDetail(task.pwdId, stoken, pdirFid)
      for (const item of items) {
        if (wanted.has(item.fid) && item.share_fid_token) map.set(item.fid, item.share_fid_token)
        if (item.dir && depth < 10) await visit(item.fid, depth + 1)
        if (map.size >= wanted.size) return
      }
    }

    await visit('0', 0)
    return map
  }

  private async flattenDir(client: QuarkClient, pdirFid: string, prefix: string, depth = 0): Promise<FlattenedFile[]> {
    if (depth > MAX_DEPTH) return []
    const items = await client.listDir(pdirFid)
    const files: FlattenedFile[] = []
    for (const item of items) {
      const relativePath = prefix ? `${prefix}/${item.file_name}` : item.file_name
      if (item.dir) {
        const children = await this.flattenDir(client, item.fid, relativePath, depth + 1)
        files.push(...children)
      } else {
        files.push({
          fid: item.fid,
          name: item.file_name,
          relativePath,
          size: Number(item.size) || 0
        })
      }
      if (files.length > MAX_FILES) throw new Error(`文件数量超过 ${MAX_FILES} 个，请缩小选择范围`)
    }
    return files
  }

  private async startDownloads(task: Task, client: QuarkClient): Promise<void> {
    if (isStopped(task)) return
    const controller = new AbortController()
    this.controllers.set(task.id, controller)
    task.status = 'downloading'
    task.message = '正在下载'
    task.error = undefined
    task.speedBps = 0
    this.emit(task, true)
    logger.info('任务', `开始下载「${task.title}」，共 ${task.files.length} 个文件`)

    const started = Date.now()
    let lowSpeedTicks = 0
    let autoSwitch = false
    const normalAccount = this.config.get().account.memberType === 'NORMAL'
    const switchThreshold = normalAccount ? 80 * 1024 : 600 * 1024
    const maxAutoSwitch = normalAccount ? 1 : 3
    const lowSpeedLimit = normalAccount ? 4 : 3
    const warmupMs = normalAccount ? 45000 : 20000
    const monitor = setInterval(() => {
      if (controller.signal.aborted || task.status !== 'downloading') return
      const switchCount = this.autoSwitches.get(task.id) ?? 0
      if (task.totalBytes < 512 * 1024 * 1024 || switchCount >= maxAutoSwitch) return
      if (Date.now() - started < warmupMs) return
      if (task.speedBps < switchThreshold) lowSpeedTicks += 1
      else lowSpeedTicks = 0
      if (lowSpeedTicks >= lowSpeedLimit) {
        lowSpeedTicks = 0
        autoSwitch = true
        this.autoSwitches.set(task.id, switchCount + 1)
        logger.info('任务', `任务「${task.title}」速度持续偏低，自动切换下载节点`)
        controller.abort()
      }
    }, 5000)

    try {
      await this.downloadAll(client, task, controller.signal)
    } finally {
      clearInterval(monitor)
    }
    this.controllers.delete(task.id)

    if (autoSwitch) {
      task.status = 'paused'
      task.message = `速度持续偏低，正在自动切换节点（${this.autoSwitches.get(task.id) || 1}/${maxAutoSwitch}）`
      task.speedBps = 0
      this.emit(task, true)
      setTimeout(() => {
        void this.autoResume(task.id)
      }, 1200)
      return
    }

    if (controller.signal.aborted || isStopped(task)) {
      task.speedBps = 0
      this.emit(task, true)
      return
    }

    const failed = task.files.filter((file) => file.status === 'failed')
    if (failed.length) {
      task.status = 'partial'
      task.message = `${failed.length} 个文件下载失败，可点击继续重试（云端缓存已保留）`
      task.speedBps = 0
      this.emit(task, true)
      logger.warn('任务', `任务「${task.title}」部分失败：${failed[0]?.error || '未知错误'}`)
      this.onFinished?.(this.clone(task))
      return
    }

    task.status = 'downloaded'
    task.downloadedBytes = task.totalBytes
    task.speedBps = 0
    task.message = '下载完成'
    this.emit(task, true)

    if (task.deleteMode === 'permanent' || task.deleteMode === 'recycle') {
      await this.deleteCloudInternal(client, task)
    } else {
      task.status = 'completed'
      task.message = '下载完成（云端缓存已保留）'
      this.emit(task, true)
      this.onFinished?.(this.clone(task))
    }
  }

  private async downloadAll(client: QuarkClient, task: Task, signal: AbortSignal): Promise<void> {
    const queue = task.files.filter((file) => file.status !== 'done' && file.status !== 'skipped')
    if (!queue.length) return

    const speedMap = new Map<string, number>()
    this.speeds.set(task.id, speedMap)
    let index = 0

    const concurrency = Math.min(
      Math.max(1, this.config.get().download.fileConcurrency),
      Math.max(1, queue.length)
    )

    const worker = async (): Promise<void> => {
      for (;;) {
        if (signal.aborted) return
        const file = queue[index]
        index += 1
        if (!file) return
        await this.downloadOne(client, task, file, signal, speedMap)
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()))

    task.speedBps = 0
    this.speeds.delete(task.id)
    this.emit(task, true)
  }

  private async downloadOne(
    client: QuarkClient,
    task: Task,
    file: TaskFile,
    signal: AbortSignal,
    speedMap: Map<string, number>
  ): Promise<void> {
    if (signal.aborted) return
    try {
      if (file.size > 0) {
        try {
          const stat = fs.statSync(file.localPath)
          if (stat.size === file.size) {
            file.status = 'done'
            file.downloaded = file.size
            file.error = undefined
            speedMap.set(file.fid, 0)
            this.recalcProgress(task)
            this.emit(task, true)
            return
          }
        } catch {
          // 文件不存在，继续下载
        }
      }

      file.status = 'downloading'
      file.error = undefined
      this.emit(task, true)

      const items = await client.fileDownload([file.fid])
      const item = items.find((entry) => entry.fid === file.fid) ?? items[0]
      if (!item?.download_url) throw new Error('无法获取下载链接，可能是会员限制或文件已失效')

      const headers = client.getDownloadHeaders()
      const refreshUrl = async (): Promise<string> => {
        const fresh = await client.fileDownload([file.fid])
        const freshItem = fresh.find((entry) => entry.fid === file.fid) ?? fresh[0]
        if (!freshItem?.download_url) throw new Error('下载链接刷新失败')
        Object.assign(headers, client.getDownloadHeaders())
        return freshItem.download_url
      }

      await downloadFile({
        url: item.download_url,
        size: file.size,
        destPath: file.localPath,
        headers,
        connections: this.config.get().download.connections,
        signal,
        refreshUrl,
        onProgress: (downloaded, _total, speed) => {
          file.downloaded = downloaded
          speedMap.set(file.fid, speed)
          task.speedBps = [...speedMap.values()].reduce((sum, value) => sum + Math.max(0, value), 0)
          this.recalcProgress(task)
          this.emit(task)
        }
      })

      const finalSize = fs.statSync(file.localPath).size
      if (file.size > 0 && finalSize !== file.size) {
        throw new Error(`文件大小不一致：期望 ${file.size}，实际 ${finalSize}`)
      }

      file.status = 'done'
      file.downloaded = file.size || file.downloaded
      file.error = undefined
      speedMap.set(file.fid, 0)
      this.recalcProgress(task)
      this.emit(task, true)
      logger.info('任务', `下载完成：${file.relativePath}`)
    } catch (error) {
      if (signal.aborted) {
        file.status = 'pending'
        speedMap.set(file.fid, 0)
        this.emit(task, true)
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      file.status = 'failed'
      file.error = message
      speedMap.set(file.fid, 0)
      task.speedBps = [...speedMap.values()].reduce((sum, value) => sum + Math.max(0, value), 0)
      this.emit(task, true)
      logger.error('任务', `下载失败 ${file.relativePath}：${message}`)
    }
  }

  private recalcProgress(task: Task): void {
    task.downloadedBytes = task.files.reduce((sum, file) => {
      if (file.status === 'done') return sum + Math.max(0, file.size || file.downloaded)
      return sum + Math.max(0, file.downloaded)
    }, 0)
  }

  private async deleteCloudInternal(client: QuarkClient, task: Task): Promise<void> {
    if (!task.cloudDirFid) {
      // 没有云端缓存可清理时也要把任务收尾，否则会永远停在「待清理」并阻塞电源操作
      task.status = 'completed'
      task.message = '下载完成（未找到云端缓存目录，请手动检查）'
      task.speedBps = 0
      this.autoSwitches.delete(task.id)
      this.emit(task, true)
      this.onFinished?.(this.clone(task))
      return
    }
    task.status = 'deleting'
    task.message = task.deleteMode === 'permanent' ? '正在永久删除云端缓存' : '正在删除云端缓存（回收站）'
    this.emit(task, true)
    try {
      await client.deleteCloudDir(task.cloudDirFid, task.deleteMode === 'permanent')
      task.cloudDirFid = undefined
      task.status = 'completed'
      task.message = task.deleteMode === 'permanent' ? '下载完成，云端缓存已永久删除' : '下载完成，云端缓存已移入回收站'
      task.speedBps = 0
      this.autoSwitches.delete(task.id)
      this.emit(task, true)
      logger.info('任务', `任务「${task.title}」完成，云端缓存已清理`)
      this.onFinished?.(this.clone(task))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      task.status = 'downloaded'
      task.message = `下载完成，但云端缓存删除失败：${message}`
      task.speedBps = 0
      this.emit(task, true)
      logger.warn('任务', `云端缓存删除失败「${task.title}」：${message}`)
      this.onFinished?.(this.clone(task))
    }
  }

  pause(id: string): Task {
    const task = this.get(id)
    if (!['downloading', 'saving', 'listing'].includes(task.status)) {
      throw new Error('当前状态无法暂停')
    }
    task.status = 'paused'
    task.message = '已暂停'
    task.speedBps = 0
    this.controllers.get(id)?.abort()
    this.emit(task, true)
    return this.clone(task)
  }

  resume(id: string): Task {
    const task = this.get(id)
    if (this.running.has(id)) throw new Error('任务正在运行')
    if (!['paused', 'partial', 'failed', 'canceled'].includes(task.status)) {
      throw new Error('当前状态无法继续')
    }
    if (!task.cloudDirFid) throw new Error('云端缓存不存在，请重新搜索并创建任务')

    if (!task.files.length) {
      task.status = 'created'
      task.message = '继续转存'
      this.emit(task, true)
      void this.run(task)
      return this.clone(task)
    }

    for (const file of task.files) {
      if (file.status === 'failed' || file.status === 'downloading') {
        file.status = 'pending'
        file.error = undefined
      }
    }
    task.status = 'downloading'
    task.message = '继续下载'
    task.error = undefined
    this.emit(task, true)

    this.running.add(id)
    const client = new QuarkClient(this.config.get().account.cookie)
    void this.startDownloads(task, client)
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error)
        task.status = 'failed'
        task.error = message
        task.message = `失败：${message}`
        this.emit(task, true)
      })
      .finally(() => this.running.delete(id))
    return this.clone(task)
  }

  cancel(id: string): Task {
    const task = this.get(id)
    if (!['downloading', 'saving', 'listing', 'paused', 'partial', 'failed'].includes(task.status)) {
      throw new Error('当前状态无法取消')
    }
    task.status = 'canceled'
    task.message = task.cloudDirFid ? '已取消，云端缓存已保留' : '已取消'
    task.speedBps = 0
    this.controllers.get(id)?.abort()
    this.emit(task, true)
    return this.clone(task)
  }

  retry(id: string): Task {
    const task = this.get(id)
    if (task.status === 'failed' && !task.cloudDirFid) {
      throw new Error('任务尚未完成转存，无法续传，请重新创建任务')
    }
    return this.resume(id)
  }

  async switchNode(id: string): Promise<Task> {
    const task = this.get(id)
    if (task.status !== 'downloading') throw new Error('只有下载中的任务可以切换节点')
    this.autoSwitches.delete(id)
    logger.info('任务', `手动切换下载节点：「${task.title}」`)
    this.controllers.get(id)?.abort()
    task.status = 'paused'
    task.message = '正在切换下载节点'
    task.speedBps = 0
    this.emit(task, true)

    const started = Date.now()
    while (this.running.has(id) && Date.now() - started < 15000) {
      await sleep(200)
    }
    if (this.running.has(id)) throw new Error('下载停止超时，请稍后重试')
    return this.resume(id)
  }

  private async autoResume(id: string): Promise<void> {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (!this.running.has(id)) {
        try {
          this.resume(id)
        } catch (error) {
          logger.warn(
            '任务',
            `自动切换节点后继续失败：${error instanceof Error ? error.message : String(error)}`
          )
        }
        return
      }
      await sleep(300)
    }
  }

  /** 永久清空 QuarkPilot 在夸克网盘中的临时缓存目录，并刷新容量信息。 */
  async cleanCloudCache(): Promise<CloudCleanupResult> {
    const runtime = this.config.get()
    if (!runtime.account.cookie) throw new Error('请先配置夸克 CK')
    if (this.running.size > 0 || this.tasks.some((task) => ACTIVE_STATUS_SET.has(task.status))) {
      throw new Error('还有任务正在运行，请先暂停或等待结束后再清空云端缓存')
    }

    const client = new QuarkClient(runtime.account.cookie)
    let beforeUsed = runtime.account.useCapacity
    let totalCapacity = runtime.account.totalCapacity
    try {
      const before = await client.memberInfo()
      beforeUsed = before.useCapacity
      totalCapacity = before.totalCapacity
    } catch {
      // 容量读取失败不影响清理
    }

    const fids = new Set<string>()
    let rootFid = ''
    try {
      const roots = await client.pathList([CACHE_ROOT_PATH])
      rootFid = roots.find((item) => item.file_path === CACHE_ROOT_PATH)?.fid || roots[0]?.fid || ''
      if (rootFid) {
        const children = await client.listDir(rootFid)
        for (const child of children) fids.add(child.fid)
      }
    } catch (error) {
      logger.warn('云端清理', `读取临时缓存目录失败：${error instanceof Error ? error.message : String(error)}`)
    }
    for (const task of this.tasks) {
      if (task.cloudDirFid) fids.add(task.cloudDirFid)
    }

    let deletedCount = 0
    let failedCount = 0
    const failures: string[] = []
    for (const fid of fids) {
      try {
        await client.deleteCloudDir(fid, true)
        deletedCount += 1
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (/已经删除|不存在|not found/i.test(message)) {
          deletedCount += 1
        } else {
          failedCount += 1
          failures.push(message)
        }
      }
    }
    if (rootFid) {
      try {
        await client.deleteCloudDir(rootFid, true)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!/已经删除|不存在|not found/i.test(message)) {
          failedCount += 1
          failures.push(message)
        }
      }
    }

    for (const task of this.tasks) {
      if (!task.cloudDirFid) continue
      task.cloudDirFid = undefined
      task.message =
        task.status === 'failed'
          ? '云端缓存已清空。可重试；若仍提示空间不足，请清理其他网盘文件或扩容。'
          : '云端缓存已清空'
      this.emit(task, true)
    }

    let afterUsed = beforeUsed
    try {
      const after = await client.memberInfo()
      afterUsed = after.useCapacity
      totalCapacity = after.totalCapacity
      this.config.setAccountInfo(
        runtime.account.nickname,
        after.memberType || runtime.account.memberType,
        after.totalCapacity,
        after.useCapacity
      )
    } catch {
      // 容量数字可能延迟更新，失败时保留清理前值
    }

    this.persistNow()
    logger.info('云端清理', `已永久清理 ${deletedCount} 个云端缓存目录${failedCount ? `，${failedCount} 个失败` : ''}`)
    if (failures.length) logger.warn('云端清理', `部分缓存删除失败：${failures.slice(0, 3).join('；')}`)
    return {
      deletedCount,
      failedCount,
      beforeUsed,
      afterUsed,
      totalCapacity,
      freedBytes: Math.max(0, beforeUsed - afterUsed)
    }
  }
  /** 清空已结束/已暂停任务的云端缓存、本地文件和任务记录 */
  async clearCloudAndLocal(id: string): Promise<TaskClearResult> {
    const task = this.get(id)
    if (!CLEARABLE_STATUS_SET.has(task.status)) {
      throw new Error('任务正在运行，请先暂停或等待结束')
    }
    if (this.running.has(id)) throw new Error('任务正在停止，请稍候再试')

    const root = task.localRoot || this.config.get().download.root
    if (!root.trim()) throw new Error('下载根目录为空，已拒绝删除本地文件')
    const resolvedRoot = path.resolve(root)
    const resolvedDir = path.resolve(task.localDir)
    const relative = path.relative(resolvedRoot, resolvedDir)
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`本地目录不在下载根目录内，已拒绝删除：${task.localDir}`)
    }

    let cloudDeleted = false
    if (task.cloudDirFid) {
      const client = new QuarkClient(this.config.get().account.cookie)
      try {
        await client.deleteCloudDir(task.cloudDirFid, task.deleteMode === 'permanent')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`云端缓存删除失败：${message}`)
      }
      // 云端已删除而本地删除失败时，记录里不能继续保留失效的 fid
      task.cloudDirFid = undefined
      cloudDeleted = true
    }

    let localDeleted = false
    if (fs.existsSync(resolvedDir)) {
      try {
        fs.rmSync(resolvedDir, { recursive: true, force: true })
        localDeleted = true
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.onUpdate(this.clone(task))
        this.persistNow()
        throw new Error(`云端缓存已清理，但本地文件删除失败：${message}`)
      }
    }

    const index = this.tasks.findIndex((item) => item.id === id)
    if (index >= 0) this.tasks.splice(index, 1)
    this.controllers.delete(id)
    this.speeds.delete(id)
    this.autoSwitches.delete(id)
    this.lastEmit.delete(id)
    this.finishedTasks.delete(id)
    this.persistNow()
    logger.info(
      '任务',
      `已清空任务「${task.title}」：云端缓存${cloudDeleted ? '已删除' : '不存在'}，本地文件${localDeleted ? '已删除' : '不存在'}，任务记录已移除`
    )
    return { cloudDeleted, localDeleted }
  }

  async deleteCloud(id: string): Promise<Task> {
    const task = this.get(id)
    if (this.running.has(id)) throw new Error('任务正在运行，无法删除云端缓存')
    if (!task.cloudDirFid) throw new Error('没有可删除的云端缓存')
    const client = new QuarkClient(this.config.get().account.cookie)
    await this.deleteCloudInternal(client, task)
    return this.clone(task)
  }

  remove(id: string): void {
    const index = this.tasks.findIndex((item) => item.id === id)
    if (index < 0) throw new Error('任务不存在')
    if (this.running.has(id)) throw new Error('任务正在运行，无法移除')
    this.tasks.splice(index, 1)
    this.autoSwitches.delete(id)
    this.persistNow()
  }
}
