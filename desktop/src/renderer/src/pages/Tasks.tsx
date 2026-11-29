import { useEffect, useState, type ReactNode } from 'react'
import type { PublicConfig, Task, TaskFile } from '../../../shared/types'
import { Badge, Button, Card, EmptyState, Modal, ProgressBar, useToast } from '../components/ui'
import { Icon } from '../components/Icons'
import { formatBytes, formatDateTime, formatEta, formatSpeed, memberLabel, percent, statusInfo } from '../utils'

interface TasksPageProps {
  tasks: Task[]
  memberType: string
  connections: number
  onRefresh: () => void
  onConfigChanged: (config: PublicConfig) => void
}

const ACTIVE_STATUSES = ['created', 'saving', 'listing', 'downloading', 'deleting']
/** 只有已结束或已暂停的任务才允许「清空云端和本地」 */
const CLEARABLE_STATUSES: Task['status'][] = ['paused', 'downloaded', 'completed', 'partial', 'failed', 'canceled']

function fileStatusText(status: TaskFile['status']): string {
  switch (status) {
    case 'done':
      return '完成'
    case 'downloading':
      return '下载中'
    case 'failed':
      return '失败'
    case 'skipped':
      return '已跳过'
    default:
      return '等待'
  }
}

function fileStatusTone(status: TaskFile['status']): string {
  switch (status) {
    case 'done':
      return 'success'
    case 'downloading':
      return 'info'
    case 'failed':
      return 'danger'
    case 'skipped':
      return 'neutral'
    default:
      return 'neutral'
  }
}

export function TasksPage({ tasks, memberType, connections, onRefresh, onConfigChanged }: TasksPageProps): ReactNode {
  const toast = useToast()
  const member = memberLabel(memberType)
  const [filter, setFilter] = useState<'all' | 'active' | 'done'>('all')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<Set<string>>(new Set())
  const [connDraft, setConnDraft] = useState(String(connections))
  const [clearTarget, setClearTarget] = useState<Task | null>(null)

  useEffect(() => {
    setConnDraft(String(connections))
  }, [connections])

  const filtered = tasks.filter((task) => {
    if (filter === 'active') return ACTIVE_STATUSES.includes(task.status) || task.status === 'paused'
    if (filter === 'done') return ['completed', 'downloaded', 'partial', 'failed', 'canceled'].includes(task.status)
    return true
  })

  const withBusy = async <T,>(id: string, action: () => Promise<T>, success?: string): Promise<boolean> => {
    setBusy((previous) => new Set(previous).add(id))
    try {
      await action()
      if (success) toast(success, 'success')
      onRefresh()
      return true
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
      return false
    } finally {
      setBusy((previous) => {
        const next = new Set(previous)
        next.delete(id)
        return next
      })
    }
  }

  const pause = (task: Task): void => {
    void withBusy(task.id, () => window.api.tasks.pause(task.id), '已暂停')
  }
  const resume = (task: Task): void => {
    void withBusy(task.id, () => window.api.tasks.resume(task.id), '已继续下载')
  }
  const cancel = (task: Task): void => {
    if (!window.confirm(`确定取消「${task.title}」吗？\n已下载的文件和云端缓存都会保留。`)) return
    void withBusy(task.id, () => window.api.tasks.cancel(task.id), '任务已取消')
  }
  const retry = (task: Task): void => {
    void withBusy(task.id, () => window.api.tasks.retry(task.id), '正在重试')
  }
  const switchNode = (task: Task): void => {
    void withBusy(task.id, () => window.api.tasks.switchNode(task.id), '已切换下载节点')
  }
  const applyConnections = async (): Promise<void> => {
    const raw = Number(connDraft)
    if (!connDraft.trim() || !Number.isFinite(raw) || raw < 1) {
      toast('请输入不小于 1 的连接数', 'warn')
      return
    }
    const value = Math.round(raw)
    if (value === connections) {
      toast(`当前已是 ${value} 连接`, 'info')
      return
    }
    try {
      const updated = await window.api.config.update({ download: { connections: value } })
      onConfigChanged(updated)
      const activeCount = tasks.filter((task) => task.status === 'downloading').length
      toast(
        activeCount > 0
          ? `已设置为 ${value} 连接；运行中的任务点「换节点」后生效`
          : `已设置为 ${value} 连接`,
        'success'
      )
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }
  const optimize = (task: Task): void => {
    void withBusy(
      task.id,
      async () => {
        const updated = await window.api.config.update({
          download: { connections: 48, fileConcurrency: 1 }
        })
        onConfigChanged(updated)
        await window.api.tasks.switchNode(task.id)
      },
      '已切换为 48 连接并重新申请节点'
    )
  }
  const deleteCloud = (task: Task): void => {
    if (!window.confirm(`确定删除云端缓存目录吗？\n${task.deleteMode === 'permanent' ? '将永久删除，无法恢复。' : '会移入夸克回收站，可恢复。'}`)) return
    void withBusy(task.id, () => window.api.tasks.deleteCloud(task.id), '云端缓存已清理')
  }
  const confirmClear = async (): Promise<void> => {
    const target = clearTarget
    if (!target) return
    const ok = await withBusy(
      target.id,
      () => window.api.tasks.clearCloudAndLocal(target.id),
      '云端缓存、本地文件和任务记录已清空'
    )
    if (ok) setClearTarget(null)
  }
  const openFolder = (task: Task): void => {
    void window.api.tasks.openFolder(task.id).catch((error) => {
      toast(error instanceof Error ? error.message : String(error), 'error')
    })
  }
  const remove = (task: Task): void => {
    if (!window.confirm('移除任务记录？已下载到本地的文件不会被删除。')) return
    void withBusy(task.id, () => window.api.tasks.remove(task.id), '任务记录已移除')
  }

  const toggleExpand = (id: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const largeActive = tasks.find(
    (task) => task.status === 'downloading' && task.totalBytes > 512 * 1024 * 1024
  )

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>网盘下载</h1>
          <p>夸克分享转存、下载与云端缓存清理；应用重启后可继续未完成任务。</p>
        </div>
        <div className="page-actions">
          <Badge tone={member.tone} dot>
            {member.text}
          </Badge>
          <Button variant="ghost" size="sm" icon="refresh" onClick={onRefresh}>
            刷新
          </Button>
        </div>
      </div>

      {memberType === 'NORMAL' && largeActive ? (
        <div className="notice notice-warn">
          <Icon name="alert" size={16} />
          <span>
            当前账号是普通用户，夸克对大文件/4K 视频常限速到 200–300 KB/s。可以先换节点；仍慢通常需要升级 SVIP。
          </span>
          <Button
            size="sm"
            variant="outline"
            icon="spark"
            disabled={busy.has(largeActive.id)}
            onClick={() => optimize(largeActive)}
          >
            48 连接并换节点
          </Button>
        </div>
      ) : null}

      <div className="tasks-toolbar">
        <div className="tasks-toolbar-info">
          <strong>每文件连接数</strong>
          <span>全局设置，对之后开始或继续的任务生效；运行中的任务点「换节点」后使用新值。</span>
        </div>
        <div className="tasks-toolbar-controls">
          <input
            className="input"
            style={{ width: 76 }}
            type="number"
            min={1}
            value={connDraft}
            onChange={(event) => setConnDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void applyConnections()
            }}
          />
          <Button size="sm" variant="outline" icon="check" onClick={() => void applyConnections()}>
            应用
          </Button>
        </div>
      </div>

      <div className="filter-tabs">
        {(
          [
            ['all', `全部 ${tasks.length}`],
            ['active', `进行中 ${tasks.filter((task) => ACTIVE_STATUSES.includes(task.status) || task.status === 'paused').length}`],
            ['done', `已结束 ${tasks.filter((task) => ['completed', 'downloaded', 'partial', 'failed', 'canceled'].includes(task.status)).length}`]
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`filter-tab ${filter === value ? 'is-active' : ''}`}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {filtered.length ? (
        <div className="task-list">
          {filtered.map((task) => {
            const info = statusInfo(task.status)
            const isBusy = busy.has(task.id)
            const open = expanded.has(task.id)
            const active = task.status === 'downloading' || task.status === 'saving' || task.status === 'listing' || task.status === 'deleting'
            const doneFiles = task.files.filter((file) => file.status === 'done').length
            return (
              <Card key={task.id} className={`task-card ${active ? 'is-active' : ''}`}>
                <div className="task-main">
                  <div className="task-head">
                    <div className="task-title-wrap">
                      <button type="button" className="task-title" onClick={() => toggleExpand(task.id)}>
                        <Icon name="chevron" size={16} className={open ? 'rotated' : ''} />
                        <span>{task.title}</span>
                      </button>
                      <Badge tone={info.tone} dot>
                        {info.text}
                      </Badge>
                      <Badge tone="neutral">{task.deleteMode === 'permanent' ? '永久删除缓存' : '回收站清理'}</Badge>
                    </div>
                    <div className="task-actions">
                      {task.status === 'downloading' || task.status === 'saving' || task.status === 'listing' ? (
                        <Button size="sm" variant="outline" icon="pause" loading={isBusy} onClick={() => pause(task)}>
                          暂停
                        </Button>
                      ) : null}
                      {task.status === 'downloading' ? (
                        <Button size="sm" variant="ghost" icon="refresh" disabled={isBusy} onClick={() => switchNode(task)}>
                          换节点
                        </Button>
                      ) : null}
                      {task.status === 'paused' || task.status === 'partial' || task.status === 'canceled' ? (
                        <Button size="sm" variant="primary" icon="play" loading={isBusy} onClick={() => resume(task)}>
                          继续
                        </Button>
                      ) : null}
                      {task.status === 'failed' ? (
                        <Button size="sm" variant="primary" icon="refresh" loading={isBusy} onClick={() => retry(task)}>
                          重试
                        </Button>
                      ) : null}
                      {task.cloudDirFid && !active ? (
                        <Button size="sm" variant="ghost" icon="broom" loading={isBusy} onClick={() => deleteCloud(task)}>
                          清理云端
                        </Button>
                      ) : null}
                      {CLEARABLE_STATUSES.includes(task.status) && !isBusy ? (
                        <Button size="sm" variant="danger" icon="trash" onClick={() => setClearTarget(task)}>
                          清空云端和本地
                        </Button>
                      ) : null}
                      {task.status === 'completed' || task.status === 'downloaded' || task.status === 'canceled' ? (
                        <Button size="sm" variant="ghost" icon="folder" onClick={() => openFolder(task)}>
                          打开文件夹
                        </Button>
                      ) : null}
                      {!active && !isBusy ? (
                        <Button size="sm" variant="ghost" icon="x" onClick={() => remove(task)}>
                          移除
                        </Button>
                      ) : null}
                      {['downloading', 'saving', 'listing', 'paused', 'partial', 'failed'].includes(task.status) && !isBusy ? (
                        <Button size="sm" variant="ghost" icon="stop" onClick={() => cancel(task)}>
                          取消
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  <div className="task-meta">
                    <span>{formatDateTime(task.createdAt)}</span>
                    <span>
                      {formatBytes(task.downloadedBytes)} / {formatBytes(task.totalBytes)}
                    </span>
                    {task.status === 'downloading' ? <span className="speed">{formatSpeed(task.speedBps)}</span> : null}
                    {task.status === 'downloading' && task.speedBps > 0 && task.totalBytes > task.downloadedBytes ? (
                      <span>预计剩余 {formatEta((task.totalBytes - task.downloadedBytes) / task.speedBps)}</span>
                    ) : null}
                    <span>
                      {doneFiles}/{task.files.length || '—'} 个文件
                    </span>
                    {task.message ? <span className="task-message">{task.message}</span> : null}
                  </div>

                  {task.totalBytes > 0 ? (
                    <ProgressBar
                      value={task.downloadedBytes}
                      max={task.totalBytes}
                      tone={task.status === 'completed' ? 'success' : task.status === 'failed' ? 'danger' : 'accent'}
                    />
                  ) : active ? (
                    <ProgressBar value={0} indeterminate tone="accent" />
                  ) : null}
                </div>

                {open ? (
                  <div className="task-detail">
                    <div className="task-paths">
                      <div>
                        <span>云端缓存</span>
                        <code>{task.cloudDirPath}</code>
                      </div>
                      <div>
                        <span>本地目录</span>
                        <code>{task.localDir}</code>
                      </div>
                      {task.error ? (
                        <div className="notice notice-danger">
                          <Icon name="alert" size={16} />
                          <span>{task.error}</span>
                        </div>
                      ) : null}
                    </div>

                    {task.files.length ? (
                      <div className="file-list">
                        <div className="file-list-head">
                          <span>文件</span>
                          <span>大小</span>
                          <span>进度</span>
                        </div>
                        {task.files.map((file) => (
                          <div key={file.fid} className="file-row">
                            <div className="file-name" title={file.relativePath}>
                              <Badge tone={fileStatusTone(file.status)}>{fileStatusText(file.status)}</Badge>
                              <span>{file.relativePath}</span>
                            </div>
                            <span className="file-size">{formatBytes(file.size)}</span>
                            <div className="file-progress">
                              {file.status === 'done' ? (
                                <span className="muted">已完成</span>
                              ) : file.status === 'failed' ? (
                                <span className="danger-text" title={file.error}>
                                  {file.error || '失败'}
                                </span>
                              ) : (
                                <>
                                  <ProgressBar value={file.downloaded} max={file.size || 1} />
                                  <span className="file-pct">{percent(file.downloaded, file.size).toFixed(1)}%</span>
                                </>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <EmptyState icon="file" title="还没有文件清单" description="转存完成后会自动读取云端文件列表。" />
                    )}
                  </div>
                ) : null}
              </Card>
            )
          })}
        </div>
      ) : (
        <Card>
          <EmptyState
            icon="download"
            title="暂无任务"
            description="在「搜索资源」中选择文件后，任务会出现在这里。"
          />
        </Card>
      )}

      <Modal
        open={clearTarget !== null}
        title="清空云端和本地"
        onClose={() => {
          if (clearTarget && busy.has(clearTarget.id)) return
          setClearTarget(null)
        }}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={clearTarget ? busy.has(clearTarget.id) : false}
              onClick={() => setClearTarget(null)}
            >
              取消
            </Button>
            <Button
              variant="danger"
              icon="trash"
              loading={clearTarget ? busy.has(clearTarget.id) : false}
              onClick={() => void confirmClear()}
            >
              确认清空
            </Button>
          </>
        }
      >
        {clearTarget ? (
          <>
            <p>
              将清空 <strong>1 个任务</strong>：{clearTarget.title}
            </p>
            <div className="task-paths">
              <div>
                <span>云端缓存</span>
                <code>{clearTarget.cloudDirFid ? clearTarget.cloudDirPath : '无（已清理）'}</code>
              </div>
              <div>
                <span>本地目录</span>
                <code>{clearTarget.localDir}</code>
              </div>
              {clearTarget.cloudDirFid ? (
                <div>
                  <span>删除方式</span>
                  <code>{clearTarget.deleteMode === 'permanent' ? '永久删除' : '移入夸克回收站'}</code>
                </div>
              ) : null}
            </div>
            <div
              className={`notice ${clearTarget.cloudDirFid && clearTarget.deleteMode === 'permanent' ? 'notice-danger' : 'notice-warn'}`}
            >
              <Icon name="alert" size={16} />
              <span>
                {clearTarget.cloudDirFid ? (
                  <>
                    云端缓存将
                    {clearTarget.deleteMode === 'permanent'
                      ? '永久删除，无法从回收站恢复'
                      : '移入夸克回收站，可恢复'}
                    ；
                  </>
                ) : (
                  '云端缓存已不存在；'
                )}
                本地目录会直接从磁盘删除，无法恢复。任务记录也会一并移除。
              </span>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  )
}
