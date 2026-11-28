import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { LogLine } from '../../../shared/types'
import { Badge, Button, Card, EmptyState, useToast } from '../components/ui'
import { Icon } from '../components/Icons'

interface LogsPageProps {
  logs: LogLine[]
  onClear: () => void
  onRefresh: () => void
}

export function LogsPage({ logs, onClear, onRefresh }: LogsPageProps): ReactNode {
  const toast = useToast()
  const [level, setLevel] = useState<'all' | LogLine['level']>('all')
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const filtered = level === 'all' ? logs : logs.filter((line) => line.level === level)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [filtered.length])

  const clear = async (): Promise<void> => {
    if (!window.confirm('清空当前日志视图？磁盘上的日志文件不会被删除。')) return
    await window.api.logs.clear()
    onClear()
    toast('日志视图已清空', 'success')
  }

  const copy = async (): Promise<void> => {
    const text = filtered
      .map((line) => `${line.time} [${line.level}] [${line.scope}] ${line.message}`)
      .join('\n')
    try {
      await navigator.clipboard.writeText(text)
      toast('已复制到剪贴板', 'success')
    } catch {
      toast('复制失败', 'error')
    }
  }

  const levelTone = (value: LogLine['level']): string => {
    if (value === 'error') return 'danger'
    if (value === 'warn') return 'warn'
    if (value === 'debug') return 'neutral'
    return 'info'
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>运行日志</h1>
          <p>CK、stoken、下载链接等敏感字段会在写入前自动脱敏。</p>
        </div>
        <div className="page-actions">
          <Button variant="ghost" size="sm" icon="copy" onClick={() => void copy()}>
            复制
          </Button>
          <Button variant="ghost" size="sm" icon="trash" onClick={() => void clear()}>
            清空视图
          </Button>
        </div>
      </div>

      <div className="filter-tabs">
        {(
          [
            ['all', '全部'],
            ['info', '信息'],
            ['warn', '警告'],
            ['error', '错误'],
            ['debug', '调试']
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`filter-tab ${level === value ? 'is-active' : ''}`}
            onClick={() => setLevel(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <Card className="logs-card">
        {filtered.length ? (
          <div className="log-list">
            {filtered.map((line) => (
              <div key={line.id} className={`log-row log-${line.level}`}>
                <span className="log-time">{new Date(line.time).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                <Badge tone={levelTone(line.level)}>{line.level.toUpperCase()}</Badge>
                <span className="log-scope">{line.scope}</span>
                <span className="log-message">{line.message}</span>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
        ) : (
          <EmptyState
            icon="logs"
            title="暂无日志"
            description="账号校验、搜索、转存、下载和签到都会记录在这里。"
            action={
              <Button variant="outline" size="sm" icon="refresh" onClick={onRefresh}>
                刷新视图
              </Button>
            }
          />
        )}
      </Card>

      <div className="footnote">
        <Icon name="shield" size={14} />
        <span>日志文件位于数据目录的 logs 子目录；敏感信息已脱敏，但仍建议不要公开分享完整日志。</span>
      </div>
    </div>
  )
}
