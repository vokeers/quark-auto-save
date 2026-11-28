import type { TaskStatus } from '../../shared/types'

export function formatBytes(bytes: number): string {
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

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '—'
  return `${formatBytes(bytesPerSecond)}/s`
}

export function formatDate(iso: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function formatDateTime(iso: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return `${formatDate(iso)} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

export function relativeTime(iso: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  const diff = Date.now() - date.getTime()
  if (!Number.isFinite(diff)) return ''
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return formatDate(iso)
}

export function memberLabel(type?: string): { text: string; tone: string } {
  switch (type) {
    case 'SUPER_VIP':
      return { text: 'SVIP', tone: 'warn' }
    case 'EXP_SVIP':
      return { text: '88VIP', tone: 'warn' }
    case 'Z_VIP':
      return { text: 'SVIP+', tone: 'warn' }
    case 'NORMAL':
      return { text: '普通用户', tone: 'neutral' }
    default:
      return { text: '类型待刷新', tone: 'neutral' }
  }
}

export function statusInfo(status: TaskStatus): { text: string; tone: string } {
  const map: Record<TaskStatus, { text: string; tone: string }> = {
    created: { text: '准备中', tone: 'neutral' },
    saving: { text: '转存中', tone: 'info' },
    listing: { text: '读取列表', tone: 'info' },
    downloading: { text: '下载中', tone: 'info' },
    paused: { text: '已暂停', tone: 'warn' },
    downloaded: { text: '待清理', tone: 'warn' },
    deleting: { text: '清理云端', tone: 'info' },
    completed: { text: '已完成', tone: 'success' },
    partial: { text: '部分失败', tone: 'warn' },
    failed: { text: '失败', tone: 'danger' },
    canceled: { text: '已取消', tone: 'neutral' }
  }
  return map[status] ?? { text: status, tone: 'neutral' }
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} 分 ${total % 60} 秒`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`
  const days = Math.floor(hours / 24)
  return `${days} 天 ${hours % 24} 小时`
}

export function percent(done: number, total: number): number {
  if (!total || total <= 0) return 0
  return Math.max(0, Math.min(100, (done / total) * 100))
}

export function shortNumber(value: number): string {
  if (value >= 100000000) return `${(value / 100000000).toFixed(1)} 亿`
  if (value >= 10000) return `${(value / 10000).toFixed(1)} 万`
  return String(value)
}

export function safeTitle(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}
