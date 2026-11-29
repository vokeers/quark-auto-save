import { useState, type ReactNode } from 'react'
import type { PublicConfig, SignStatus, Task } from '../../../shared/types'
import { Badge, Button, Card, EmptyState, ProgressBar } from '../components/ui'
import { Icon } from '../components/Icons'
import { formatBytes, formatDateTime, formatEta, memberLabel, relativeTime, statusInfo } from '../utils'

interface DashboardProps {
  config: PublicConfig
  tasks: Task[]
  signStatus: SignStatus | null
  signing: boolean
  onSign: () => void
  onNavigate: (page: string, keyword?: string) => void
}

function Stat({
  icon,
  label,
  value,
  hint
}: {
  icon: 'download' | 'check' | 'cloud' | 'clock'
  label: string
  value: ReactNode
  hint?: string
}): ReactNode {
  return (
    <div className="stat">
      <div className="stat-icon">
        <Icon name={icon} size={18} />
      </div>
      <div className="stat-main">
        <span className="stat-label">{label}</span>
        <strong className="stat-value">{value}</strong>
        {hint ? <span className="stat-hint">{hint}</span> : null}
      </div>
    </div>
  )
}

export function Dashboard({ config, tasks, signStatus, signing, onSign, onNavigate }: DashboardProps): ReactNode {
  const [keyword, setKeyword] = useState('')
  const active = tasks.filter((task) => ['created', 'saving', 'listing', 'downloading', 'deleting'].includes(task.status))
  const completed = tasks.filter((task) => task.status === 'completed')
  const totalDownloaded = completed.reduce((sum, task) => sum + task.totalBytes, 0)
  const recent = tasks.slice(0, 4)
  const today = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })
  const member = memberLabel(config.account.memberType)
  const heavyActive = active.some((task) => task.totalBytes > 1024 ** 3)

  const quickSearch = (): void => {
    onNavigate('search', keyword.trim())
  }

  return (
    <div className="page">
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">{today}</span>
          <h1>把网盘里的资源，变成硬盘里的文件。</h1>
          <p>PanHub 搜索 → 夸克转存 → 多线程下载 → 自动清理云端缓存。全程只需要一个 CK。</p>
          <div className="hero-search">
            <Icon name="search" size={18} />
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') quickSearch()
              }}
              placeholder="搜索电影、剧集、课程、电子书…"
            />
            <Button variant="primary" size="sm" icon="arrowRight" onClick={quickSearch}>
              搜索
            </Button>
          </div>
        </div>
        <div className="hero-orb" aria-hidden="true">
          <Icon name="cloud" size={72} />
        </div>
      </section>

      <div className="stats-grid">
        <Stat icon="download" label="进行中" value={active.length} hint={active[0]?.title || '暂无任务'} />
        <Stat icon="check" label="已完成" value={completed.length} hint="包含已清理云端缓存的任务" />
        <Stat icon="cloud" label="累计下载" value={formatBytes(totalDownloaded)} hint={`${tasks.length} 个任务记录`} />
        <Stat
          icon="clock"
          label="今日签到"
          value={signStatus?.todaySigned ? '已完成' : signStatus?.configured ? '待签到' : '未配置'}
          hint={signStatus?.lastResult || '配置手机端参数后自动签到'}
        />
      </div>

      <div className="grid grid-2">
        <Card
          title="账号与签到"
          subtitle="CK 用于转存和下载；签到参数单独配置"
          actions={
            <Button size="sm" variant="ghost" icon="settings" onClick={() => onNavigate('account')}>
              设置
            </Button>
          }
        >
          <div className="account-row">
            <div className="avatar">{config.account.nickname ? config.account.nickname.slice(0, 1) : 'Q'}</div>
            <div className="account-main">
              <strong>{config.account.nickname || '未连接夸克账号'}</strong>
              <span>
                {config.account.cookieSet ? `CK 已配置 · ${member.text}` : 'CK 未配置'}
                {config.checkin.configured ? ' · 签到参数已配置' : ' · 签到参数未配置'}
              </span>
            </div>
            <Badge tone={config.account.cookieSet ? 'success' : 'warn'} dot>
              {config.account.cookieSet ? '在线' : '待配置'}
            </Badge>
          </div>

          {config.account.memberType === 'NORMAL' && heavyActive ? (
            <div className="notice notice-warn">
              <Icon name="alert" size={16} />
              <span>普通账号下载大文件可能被限速到 200–300KB/s；任务页可换节点，或升级 SVIP。</span>
            </div>
          ) : null}

          <div className="sign-panel">
            <div>
              <span className="muted">自动签到</span>
              <strong>{signStatus?.auto ? '已开启' : '已关闭'}</strong>
              <span className="muted">每天 {signStatus?.time || '08:05'}</span>
            </div>
            <Button
              variant={signStatus?.configured ? 'primary' : 'outline'}
              size="sm"
              icon="spark"
              loading={signing}
              disabled={!signStatus?.configured}
              onClick={onSign}
            >
              {signStatus?.todaySigned ? '今日已签到' : '立即签到'}
            </Button>
          </div>
          {!config.checkin.configured ? (
            <div className="notice notice-warn">
              <Icon name="alert" size={16} />
              <span>
                {signStatus?.cookieKind === 'pc'
                  ? '当前 CK 是 PC 端 CK，无法单独签到；需要手机端抓包得到的 kps / sign / vcode。'
                  : '还没有可用的签到参数：请粘贴含 kps / sign / vcode 的完整 CK，或在账号页手动填写。'}
              </span>
            </div>
          ) : null}
        </Card>

        <Card
          title="下载设置"
          subtitle="当前生效的下载策略"
          actions={
            <Button size="sm" variant="ghost" icon="settings" onClick={() => onNavigate('settings')}>
              修改
            </Button>
          }
        >
          <div className="settings-summary">
            <div>
              <span>下载目录</span>
              <strong title={config.download.root}>{config.download.root}</strong>
            </div>
            <div>
              <span>并发文件</span>
              <strong>{config.download.fileConcurrency}</strong>
            </div>
            <div>
              <span>每文件连接</span>
              <strong>{config.download.connections}</strong>
            </div>
            <div>
              <span>完成后</span>
              <strong>{config.download.deleteMode === 'permanent' ? '永久删除云端缓存' : '云端缓存移入回收站'}</strong>
            </div>
          </div>
          <div className="notice">
            <Icon name="shield" size={16} />
            <span>CK 使用 Windows 系统加密保存在本机，不会上传到 PanHub 或其他第三方。</span>
          </div>
        </Card>
      </div>

      <Card
        title="最近任务"
        subtitle="点击任务可查看文件级进度"
        actions={
          <Button size="sm" variant="ghost" icon="arrowRight" onClick={() => onNavigate('tasks')}>
            全部任务
          </Button>
        }
      >
        {recent.length ? (
          <div className="recent-list">
            {recent.map((task) => {
              const info = statusInfo(task.status)
              return (
                <button key={task.id} type="button" className="recent-row" onClick={() => onNavigate('tasks')}>
                  <div className="recent-main">
                    <div className="recent-title">
                      <span>{task.title}</span>
                      <Badge tone={info.tone}>{info.text}</Badge>
                    </div>
                    <div className="recent-meta">
                      <span>{formatDateTime(task.createdAt)}</span>
                      <span>{relativeTime(task.updatedAt)}</span>
                      <span>
                        {formatBytes(task.downloadedBytes)} / {formatBytes(task.totalBytes)}
                      </span>
                      {task.status === 'downloading' && task.speedBps > 0 && task.totalBytes > task.downloadedBytes ? (
                        <span>剩余 {formatEta((task.totalBytes - task.downloadedBytes) / task.speedBps)}</span>
                      ) : null}
                    </div>
                    <ProgressBar
                      value={task.downloadedBytes}
                      max={task.totalBytes || 1}
                      tone={task.status === 'completed' ? 'success' : task.status === 'failed' ? 'danger' : 'accent'}
                    />
                  </div>
                  <Icon name="chevron" size={18} />
                </button>
              )
            })}
          </div>
        ) : (
          <EmptyState
            icon="search"
            title="还没有任务"
            description="去搜索一个资源，选择文件后就能开始转存和下载。"
            action={
              <Button variant="primary" size="sm" icon="search" onClick={() => onNavigate('search')}>
                开始搜索
              </Button>
            }
          />
        )}
      </Card>

      <div className="footnote">
        <Icon name="alert" size={14} />
        <span>请只下载你有权访问的内容，并遵守夸克网盘服务条款。PanHub 为第三方搜索源，可用性不受本客户端控制。</span>
      </div>
    </div>
  )
}
