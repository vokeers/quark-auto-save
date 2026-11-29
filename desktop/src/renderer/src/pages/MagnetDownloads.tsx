import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { MagnetTask, MagnetTaskStatus, PublicConfig } from '../../../shared/types'
import { Badge, Button, Card, EmptyState, Modal, ProgressBar, useToast } from '../components/ui'
import { Icon } from '../components/Icons'
import { formatBytes, formatEta, formatSpeed } from '../utils'

interface MagnetDownloadsPageProps {
  config: PublicConfig
  focusTaskId: string
  onFocusHandled: () => void
  onGoSearch: () => void
}

const TASK_STATUS: Record<MagnetTaskStatus, { text: string; tone: string }> = {
  queued: { text: '排队中', tone: 'neutral' },
  metadata: { text: '获取元数据', tone: 'info' },
  selecting: { text: '选择文件', tone: 'warn' },
  downloading: { text: '下载中', tone: 'info' },
  paused: { text: '已暂停', tone: 'warn' },
  completed: { text: '已完成', tone: 'success' },
  failed: { text: '失败', tone: 'danger' },
  canceled: { text: '已取消', tone: 'neutral' }
}

const ACTIVE_STATUS: MagnetTaskStatus[] = ['queued', 'metadata', 'selecting', 'downloading']

function sortTasks(list: MagnetTask[]): MagnetTask[] {
  return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

function upsertTask(list: MagnetTask[], task: MagnetTask): MagnetTask[] {
  const index = list.findIndex((item) => item.id === task.id)
  if (index < 0) return sortTasks([task, ...list])
  const next = [...list]
  next[index] = task
  return sortTasks(next)
}

function speedText(value: number): string {
  return value > 0 ? formatSpeed(value) : '0 B/s'
}

function isMagnetLinkValid(task: MagnetTask): boolean {
  return /^[a-f0-9]{40}$/i.test(task.hash) && /^magnet:\?xt=urn:btih:/i.test(task.magnet)
}

function resourceInfo(task: MagnetTask): { text: string; tone: string } {
  if (task.status === 'metadata') return { text: '资源校验中', tone: 'info' }
  if (task.status === 'failed') {
    return { text: task.files.length ? '下载中断' : '资源无响应', tone: 'danger' }
  }
  if (task.stalled) return { text: '长时间无速度', tone: 'danger' }
  if (task.status === 'completed') return { text: '资源有效', tone: 'success' }
  if (task.files.length) return { text: '资源有效', tone: 'success' }
  if (task.peers > 0) return { text: `已连接 ${task.peers} 个 peer`, tone: 'info' }
  return { text: '等待 peer', tone: 'warn' }
}

export function MagnetDownloadsPage({
  config,
  focusTaskId,
  onFocusHandled,
  onGoSearch
}: MagnetDownloadsPageProps): ReactNode {
  const toast = useToast()
  const [tasks, setTasks] = useState<MagnetTask[]>([])
  const [selectId, setSelectId] = useState('')
  const [filePicked, setFilePicked] = useState<Record<number, boolean>>({})
  const [removeId, setRemoveId] = useState('')
  const [deleteFiles, setDeleteFiles] = useState(false)
  const [actingId, setActingId] = useState('')

  const watchRef = useRef('')
  const initializedSelectRef = useRef('')

  useEffect(() => {
    let alive = true
    void window.api.magnetTasks
      .list()
      .then((list) => {
        if (alive) setTasks(sortTasks(list))
      })
      .catch(() => undefined)
    const off = window.api.events.onMagnetTask((task) => {
      setTasks((previous) => upsertTask(previous, task))
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  useEffect(() => {
    if (focusTaskId) watchRef.current = focusTaskId
  }, [focusTaskId])

  useEffect(() => {
    const id = watchRef.current
    if (!id) return
    const task = tasks.find((item) => item.id === id)
    if (!task) return
    if (task.status === 'selecting') {
      watchRef.current = ''
      setSelectId(task.id)
      onFocusHandled()
    } else if (task.status === 'failed') {
      watchRef.current = ''
      toast(task.error ? `磁力任务失败：${task.error}` : '资源无响应，建议换一个资源', 'error')
      onFocusHandled()
    } else if (task.status !== 'metadata') {
      watchRef.current = ''
      onFocusHandled()
    }
  }, [tasks, onFocusHandled, toast])

  useEffect(() => {
    if (!selectId) {
      initializedSelectRef.current = ''
      return
    }
    const task = tasks.find((item) => item.id === selectId)
    if (!task || task.status !== 'selecting') {
      setSelectId('')
      return
    }
    if (initializedSelectRef.current !== selectId) {
      const next: Record<number, boolean> = {}
      for (const file of task.files) next[file.index] = file.selected
      setFilePicked(next)
      initializedSelectRef.current = selectId
    }
  }, [selectId, tasks])

  const activeTaskCount = tasks.filter((task) => ACTIVE_STATUS.includes(task.status)).length
  const completedCount = tasks.filter((task) => task.status === 'completed').length
  const totalDownloadSpeed = tasks.reduce(
    (sum, task) => sum + (task.status === 'downloading' || task.seed ? task.speedBps : 0),
    0
  )
  const totalUploadSpeed = tasks.reduce(
    (sum, task) => sum + (task.status === 'downloading' || task.seed ? task.uploadSpeedBps : 0),
    0
  )
  const totalPeers = tasks.reduce(
    (sum, task) => sum + (ACTIVE_STATUS.includes(task.status) || task.seed ? task.peers : 0),
    0
  )
  const selectTask = selectId ? tasks.find((task) => task.id === selectId) || null : null
  const removeTask = removeId ? tasks.find((task) => task.id === removeId) || null : null
  const fileEntries = selectTask?.files || []
  const pickedFiles = fileEntries.filter((file) => filePicked[file.index])
  const pickedBytes = pickedFiles.reduce((sum, file) => sum + file.length, 0)

  const goSearch = (): void => {
    setSelectId('')
    setRemoveId('')
    onGoSearch()
  }

  const pauseTask = async (task: MagnetTask): Promise<void> => {
    setActingId(task.id)
    try {
      const next = await window.api.magnetTasks.pause(task.id)
      setTasks((previous) => upsertTask(previous, next))
      toast('磁力任务已暂停', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setActingId('')
    }
  }

  const resumeTask = async (task: MagnetTask): Promise<void> => {
    setActingId(task.id)
    try {
      const next = await window.api.magnetTasks.resume(task.id)
      setTasks((previous) => upsertTask(previous, next))
      if (next.status === 'failed') {
        toast(next.error || '重试失败，建议换一个资源', 'error')
      } else {
        toast(next.status === 'queued' ? '已加入队列，等待其他任务完成' : '磁力任务已继续', 'success')
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setActingId('')
    }
  }

  const openFolder = async (task: MagnetTask): Promise<void> => {
    try {
      await window.api.magnetTasks.openFolder(task.id)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const stopSeedTask = async (task: MagnetTask): Promise<void> => {
    setActingId(task.id)
    try {
      const next = await window.api.magnetTasks.stopSeed(task.id)
      setTasks((previous) => upsertTask(previous, next))
      toast('已停止做种', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setActingId('')
    }
  }

  const reloadTasks = async (): Promise<void> => {
    try {
      setTasks(sortTasks(await window.api.magnetTasks.list()))
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const startSelected = async (): Promise<void> => {
    if (!selectTask) return
    if (!pickedFiles.length) {
      toast('请至少选择一个文件', 'warn')
      return
    }
    setActingId(selectTask.id)
    try {
      const next = await window.api.magnetTasks.start(
        selectTask.id,
        pickedFiles.map((file) => file.index)
      )
      setTasks((previous) => upsertTask(previous, next))
      setSelectId('')
      if (next.status === 'failed') {
        toast(next.error || '启动下载失败，建议换一个资源', 'error')
      } else {
        toast(next.status === 'queued' ? '已加入队列，等待其他任务完成' : '已开始下载磁力文件', 'success')
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setActingId('')
    }
  }

  const confirmRemove = async (): Promise<void> => {
    if (!removeTask) return
    setActingId(removeTask.id)
    try {
      await window.api.magnetTasks.remove(removeTask.id, deleteFiles)
      setTasks((previous) => previous.filter((task) => task.id !== removeTask.id))
      if (selectId === removeTask.id) setSelectId('')
      setRemoveId('')
      toast(deleteFiles ? '任务和已下载文件已删除' : '任务记录已删除', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setActingId('')
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>磁力下载</h1>
          <p>内置 BT 引擎任务；任务卡会显示下载/上传速度、磁力链接与资源状态，长时间没有速度时可换一个资源。</p>
        </div>
        <div className="page-actions">
          <Button variant="ghost" size="sm" icon="search" onClick={goSearch}>
            磁力搜索
          </Button>
          <Button variant="outline" size="sm" icon="refresh" onClick={() => void reloadTasks()}>
            刷新任务
          </Button>
        </div>
      </div>

      <div className="magnet-task-summary">
        <div>
          <span>进行中</span>
          <strong>{activeTaskCount}</strong>
        </div>
        <div>
          <span>下载速度</span>
          <strong>{speedText(totalDownloadSpeed)}</strong>
        </div>
        <div>
          <span>上传速度</span>
          <strong>{speedText(totalUploadSpeed)}</strong>
        </div>
        <div>
          <span>Peers</span>
          <strong>{totalPeers}</strong>
        </div>
        <div>
          <span>已完成</span>
          <strong>{completedCount}</strong>
        </div>
      </div>

      <Card
        title="磁力下载任务"
        subtitle={`${activeTaskCount} 个进行中 · ${tasks.length} 个任务记录 · 保存到 ${config.magnet.dir}`}
        actions={
          <Button size="sm" variant="ghost" icon="refresh" onClick={() => void reloadTasks()}>
            刷新
          </Button>
        }
      >
        {tasks.length ? (
          <div className="magnet-task-list">
            {tasks.map((task) => {
              const info = TASK_STATUS[task.status]
              const pct = Math.round(task.progress * 100)
              const active = ACTIVE_STATUS.includes(task.status) || task.seed
              const linkValid = isMagnetLinkValid(task)
              const resource = resourceInfo(task)
              return (
                <div key={task.id} className={`magnet-task ${active ? 'is-active' : ''}`}>
                  <div className="magnet-task-head">
                    <div className="magnet-task-title">
                      <Icon name={task.status === 'completed' ? 'check' : 'link'} size={16} />
                      <span title={task.title}>{task.title}</span>
                      <Badge tone={info.tone}>{info.text}</Badge>
                      <Badge tone={linkValid ? 'success' : 'danger'}>
                        {linkValid ? '磁力链接有效' : '磁力链接无效'}
                      </Badge>
                      <Badge tone={resource.tone}>{resource.text}</Badge>
                      {task.seed ? <Badge tone="success">做种中</Badge> : null}
                    </div>
                    <div className="magnet-task-actions">
                      {task.status === 'selecting' ? (
                        <Button size="sm" variant="primary" icon="check" onClick={() => setSelectId(task.id)}>
                          选择文件
                        </Button>
                      ) : null}
                      {['downloading', 'queued', 'metadata'].includes(task.status) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="pause"
                          loading={actingId === task.id}
                          onClick={() => void pauseTask(task)}
                        >
                          暂停
                        </Button>
                      ) : null}
                      {['paused', 'failed'].includes(task.status) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="play"
                          loading={actingId === task.id}
                          onClick={() => void resumeTask(task)}
                        >
                          {task.status === 'failed' ? '重试' : '继续'}
                        </Button>
                      ) : null}
                      {task.seed ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon="stop"
                          loading={actingId === task.id}
                          onClick={() => void stopSeedTask(task)}
                        >
                          停止做种
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" icon="folder" onClick={() => void openFolder(task)}>
                        目录
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="trash"
                        onClick={() => {
                          setRemoveId(task.id)
                          setDeleteFiles(false)
                        }}
                      >
                        删除
                      </Button>
                    </div>
                  </div>

                  <ProgressBar
                    value={pct}
                    max={100}
                    tone={
                      task.status === 'completed'
                        ? 'success'
                        : task.status === 'failed' || task.stalled
                          ? 'danger'
                          : 'accent'
                    }
                  />

                  <div className="magnet-task-meta">
                    <span className={task.error ? 'danger-text' : ''}>
                      {task.error ||
                        (task.total
                          ? `${formatBytes(task.downloaded)} / ${formatBytes(task.total)} · ${pct}%`
                          : `${pct}%`)}
                    </span>
                    {task.status === 'downloading' || task.seed ? (
                      <>
                        <span>下载 {speedText(task.speedBps)}</span>
                        <span>上传 {speedText(task.uploadSpeedBps)}</span>
                      </>
                    ) : null}
                    {task.peers ? <span>{task.peers} peers</span> : null}
                    {task.status === 'downloading' && task.total > task.downloaded && task.speedBps > 0 ? (
                      <span>剩余 {formatEta((task.total - task.downloaded) / task.speedBps)}</span>
                    ) : null}
                    <span className="magnet-task-dir" title={task.dir}>
                      {task.dir}
                    </span>
                  </div>

                  {!linkValid || task.status === 'failed' || task.stalled ? (
                    <div className="notice notice-warn magnet-task-warning">
                      <Icon name="alert" size={16} />
                      <span>
                        {!linkValid
                          ? '磁力链接格式无效，请删除任务后重新选择资源。'
                          : task.status === 'failed'
                            ? '下载没有响应：该磁力可能已失效或没有 peer。建议换一个资源。'
                            : '任务长时间没有速度：该资源可能已失效。建议换一个资源。'}
                      </span>
                      <Button size="sm" variant="outline" icon="search" onClick={goSearch}>
                        换资源
                      </Button>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : (
          <EmptyState
            icon="download"
            title="还没有磁力任务"
            description="去磁力搜索选择资源，点击「下载」后任务会出现在这里，并显示磁力链接与资源状态。"
            action={
              <Button variant="primary" size="sm" icon="search" onClick={goSearch}>
                去磁力搜索
              </Button>
            }
          />
        )}
      </Card>

      <div className="footnote">
        <Icon name="alert" size={14} />
        <span>
          磁力资源来自第三方站点，请自行确认内容合法性；冷门资源可能因缺少 peer 没有速度，任务异常时会提示换资源。
        </span>
      </div>

      <Modal
        open={Boolean(selectTask)}
        title="选择要下载的文件"
        wide
        onClose={() => setSelectId('')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setSelectId('')}>
              稍后再说
            </Button>
            <Button
              variant="primary"
              icon="download"
              loading={Boolean(selectTask && actingId === selectTask.id)}
              disabled={!pickedFiles.length}
              onClick={() => void startSelected()}
            >
              开始下载（{pickedFiles.length}）
            </Button>
          </>
        }
      >
        {selectTask ? (
          <>
            <div className="magnet-file-toolbar">
              <div>
                <strong>{selectTask.title}</strong>
                <span className="muted">
                  已选 {pickedFiles.length} / {fileEntries.length} 个文件
                  {pickedBytes > 0 ? ` · 约 ${formatBytes(pickedBytes)}` : ''}
                </span>
              </div>
              <div className="row-actions">
                <Button
                  size="sm"
                  variant="ghost"
                  icon="check"
                  onClick={() => {
                    const next: Record<number, boolean> = {}
                    for (const file of fileEntries) next[file.index] = true
                    setFilePicked(next)
                  }}
                >
                  全选
                </Button>
                <Button size="sm" variant="ghost" icon="x" onClick={() => setFilePicked({})}>
                  全不选
                </Button>
              </div>
            </div>
            <div className="magnet-file-list">
              {fileEntries.length ? (
                fileEntries.map((file) => (
                  <label key={file.index} className="magnet-file-row">
                    <span className="checkbox">
                      <input
                        type="checkbox"
                        checked={Boolean(filePicked[file.index])}
                        onChange={() =>
                          setFilePicked((previous) => ({ ...previous, [file.index]: !previous[file.index] }))
                        }
                      />
                      <span />
                    </span>
                    <Icon name="file" size={15} className="tree-file-icon" />
                    <span className="magnet-file-name" title={file.name}>
                      {file.name}
                    </span>
                    <span className="magnet-file-size">{formatBytes(file.length)}</span>
                  </label>
                ))
              ) : (
                <div className="magnet-file-empty">没有读取到文件列表</div>
              )}
            </div>
          </>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(removeTask)}
        title="删除磁力任务"
        onClose={() => setRemoveId('')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRemoveId('')}>
              取消
            </Button>
            <Button
              variant="danger"
              icon="trash"
              loading={Boolean(removeTask && actingId === removeTask.id)}
              onClick={() => void confirmRemove()}
            >
              删除
            </Button>
          </>
        }
      >
        {removeTask ? (
          <div className="magnet-delete">
            <p>{removeTask.title}</p>
            <label className="magnet-delete-option">
              <span className="checkbox">
                <input type="checkbox" checked={deleteFiles} onChange={() => setDeleteFiles((value) => !value)} />
                <span />
              </span>
              <span>
                同时删除已下载文件
                <em>{removeTask.dir}</em>
              </span>
            </label>
            <div className="notice notice-warn">
              <Icon name="alert" size={16} />
              <span>正在进行中的磁力下载会被立即停止，删除文件后无法恢复。</span>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  )
}
