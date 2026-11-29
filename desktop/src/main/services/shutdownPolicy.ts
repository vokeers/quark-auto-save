import type { PowerAction, Task, TaskStatus } from '../../shared/types'

/** 仍在占用下载队列的状态 */
const ACTIVE_STATUSES: TaskStatus[] = ['created', 'saving', 'listing', 'downloading', 'downloaded', 'deleting']
/** 有任务未成功时不自动关机 */
const BLOCKED_STATUSES: TaskStatus[] = ['paused', 'partial', 'failed']
/** 任务已结束（用于判断本次运行确实有任务跑完） */
const FINISHED_STATUSES: TaskStatus[] = ['completed', 'partial', 'failed', 'canceled']

export const ACTIVE_STATUS_SET = new Set<TaskStatus>(ACTIVE_STATUSES)
export const BLOCKED_STATUS_SET = new Set<TaskStatus>(BLOCKED_STATUSES)
export const FINISHED_STATUS_SET = new Set<TaskStatus>(FINISHED_STATUSES)

export type ShutdownDecision = 'ok' | 'disabled' | 'no-finish' | 'busy' | 'blocked' | 'no-completed'

/** 其他下载来源（磁力任务）的活动快照 */
export interface ExternalActivity {
  active: boolean
  blocked: boolean
  completed: number
}

/**
 * 判断是否该在任务全部结束后执行电源操作：
 * - 只有本次运行中确实有任务结束（finishedThisSession 或磁力完成数 > 0）才会触发，避免启动即关机
 * - 仍有任务在下载/转存/清理时等待
 * - 存在暂停/部分失败/失败任务时跳过，避免"失败了还关机"
 * - 至少有一个任务成功完成（夸克或磁力）
 */
export function evaluateShutdown(
  tasks: Task[],
  options: { enabled: boolean; finishedThisSession: number; external?: ExternalActivity }
): ShutdownDecision {
  if (!options.enabled) return 'disabled'
  const external = options.external
  if (options.finishedThisSession + (external?.completed ?? 0) === 0) return 'no-finish'
  if (tasks.some((task) => ACTIVE_STATUS_SET.has(task.status)) || external?.active) return 'busy'
  if (tasks.some((task) => BLOCKED_STATUS_SET.has(task.status)) || external?.blocked) return 'blocked'
  if (!tasks.some((task) => task.status === 'completed') && !(external?.completed ?? 0)) return 'no-completed'
  return 'ok'
}

export interface PowerPlan {
  /** true 表示用系统原生倒计时（shutdown /t），可用 shutdown /a 撤销 */
  nativeDelay: boolean
  command: string
  args: string[]
}

const SLEEP_SCRIPT =
  'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)'

/** 把「关机 / 睡眠 / 休眠」翻译成可执行的命令 */
export function buildPowerPlan(action: PowerAction, delaySeconds: number): PowerPlan {
  const seconds = Math.max(0, Math.min(3600, Math.round(delaySeconds)))
  if (action === 'shutdown') {
    return { nativeDelay: true, command: 'shutdown', args: ['/s', '/t', String(seconds)] }
  }
  if (action === 'hibernate') {
    return { nativeDelay: false, command: 'shutdown', args: ['/h'] }
  }
  return {
    nativeDelay: false,
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', SLEEP_SCRIPT]
  }
}

export function powerActionLabel(action: PowerAction): string {
  if (action === 'sleep') return '睡眠'
  if (action === 'hibernate') return '休眠'
  return '关机'
}
