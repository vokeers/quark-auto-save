import type { Task, TaskStatus } from '../../shared/types'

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

/**
 * 判断是否该在任务全部结束后关机：
 * - 只有本次运行中确实有任务结束（finishedThisSession > 0）才会触发，避免启动即关机
 * - 仍有任务在下载/转存/清理时等待
 * - 存在暂停/部分失败/失败任务时跳过，避免"失败了还关机"
 * - 至少有一个任务成功完成
 */
export function evaluateShutdown(
  tasks: Task[],
  options: { enabled: boolean; finishedThisSession: number }
): ShutdownDecision {
  if (!options.enabled) return 'disabled'
  if (options.finishedThisSession === 0) return 'no-finish'
  if (tasks.some((task) => ACTIVE_STATUS_SET.has(task.status))) return 'busy'
  if (tasks.some((task) => BLOCKED_STATUS_SET.has(task.status))) return 'blocked'
  if (!tasks.some((task) => task.status === 'completed')) return 'no-completed'
  return 'ok'
}
