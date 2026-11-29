import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type {
  LogLine,
  MagnetTask,
  PowerAction,
  PublicConfig,
  ShutdownState,
  SignStatus,
  Task
} from '../../shared/types'
import { Button, Spinner, ToastProvider, useToast } from './components/ui'
import { Icon, type IconName } from './components/Icons'
import { Dashboard } from './pages/Dashboard'
import { SearchPage } from './pages/Search'
import { MagnetPage } from './pages/Magnet'
import { MagnetDownloadsPage } from './pages/MagnetDownloads'
import { TasksPage } from './pages/Tasks'
import { AccountPage } from './pages/Account'
import { SettingsPage } from './pages/Settings'
import { LogsPage } from './pages/Logs'

type Page = 'dashboard' | 'search' | 'magnet' | 'tasks' | 'magnetTasks' | 'account' | 'settings' | 'logs'

const NAV: Array<{ id: Page; label: string; icon: IconName }> = [
  { id: 'dashboard', label: '概览', icon: 'home' },
  { id: 'search', label: '网盘搜索', icon: 'search' },
  { id: 'tasks', label: '网盘下载', icon: 'cloud' },
  { id: 'magnet', label: '磁力搜索', icon: 'link' },
  { id: 'magnetTasks', label: '磁力下载', icon: 'download' },
  { id: 'account', label: '账号与签到', icon: 'user' },
  { id: 'settings', label: '设置', icon: 'settings' },
  { id: 'logs', label: '运行日志', icon: 'logs' }
]

const PAGE_META: Record<Page, { title: string; subtitle: string }> = {
  dashboard: { title: '概览', subtitle: '账号、签到和下载状态' },
  search: { title: '网盘搜索', subtitle: 'PanHub → 夸克转存 → 本地下载' },
  magnet: { title: '磁力搜索', subtitle: '地址公报解算 → 内置 BT 下载' },
  tasks: { title: '网盘下载', subtitle: '夸克转存、下载与云端清理' },
  magnetTasks: { title: '磁力下载', subtitle: '内置 BT 引擎任务与文件选择' },
  account: { title: '账号与签到', subtitle: 'CK 与手机端签到参数' },
  settings: { title: '设置', subtitle: '下载、应用和搜索源' },
  logs: { title: '运行日志', subtitle: '诊断与问题排查' }
}

const POWER_LABEL: Record<PowerAction, string> = { shutdown: '关机', sleep: '睡眠', hibernate: '休眠' }

function AppShell(): ReactNode {
  const toast = useToast()
  const [page, setPage] = useState<Page>('dashboard')
  const [searchSeed, setSearchSeed] = useState({ keyword: '', nonce: 0 })
  const [magnetFocusId, setMagnetFocusId] = useState('')
  const [config, setConfig] = useState<PublicConfig | null>(null)
  const [tasks, setTasks] = useState<Task[]>([])
  const [magnetTasks, setMagnetTasks] = useState<MagnetTask[]>([])
  const [logs, setLogs] = useState<LogLine[]>([])
  const [signStatus, setSignStatus] = useState<SignStatus | null>(null)
  const [shutdown, setShutdown] = useState<ShutdownState | null>(null)
  const [clock, setClock] = useState(Date.now())
  const [ready, setReady] = useState(false)
  const [signing, setSigning] = useState(false)

  const refreshConfig = useCallback(async (): Promise<PublicConfig | null> => {
    try {
      const next = await window.api.config.get()
      setConfig(next)
      return next
    } catch {
      return null
    }
  }, [])

  const refreshSignStatus = useCallback(async (): Promise<void> => {
    try {
      setSignStatus(await window.api.checkin.status())
    } catch {
      // 忽略状态刷新失败
    }
  }, [])

  const reloadTasks = useCallback(async (): Promise<void> => {
    try {
      setTasks(await window.api.tasks.list())
    } catch {
      // 忽略刷新失败
    }
  }, [])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [nextConfig, nextTasks, nextLogs, nextSign] = await Promise.all([
          window.api.config.get(),
          window.api.tasks.list(),
          window.api.logs.list(),
          window.api.checkin.status()
        ])
        if (!alive) return
        setConfig(nextConfig)
        setTasks(nextTasks)
        setLogs(nextLogs.slice(-800))
        setSignStatus(nextSign)
        void window.api.magnetTasks
          .list()
          .then((list) => {
            if (alive) setMagnetTasks(list)
          })
          .catch(() => undefined)
        void window.api.system
          .shutdownState()
          .then((state) => setShutdown(state))
          .catch(() => undefined)
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        if (alive) setReady(true)
      }
    })()

    const offTask = window.api.events.onTask((task) => {
      setTasks((previous) => {
        const index = previous.findIndex((item) => item.id === task.id)
        if (index < 0) return [task, ...previous]
        const next = [...previous]
        next[index] = task
        return next
      })
    })

    const offMagnetTask = window.api.events.onMagnetTask((task) => {
      setMagnetTasks((previous) => {
        const index = previous.findIndex((item) => item.id === task.id)
        if (index < 0) return [task, ...previous]
        const next = [...previous]
        next[index] = task
        return next
      })
    })

    const offSign = window.api.events.onSign((result) => {
      toast(result.message, result.success ? 'success' : 'error')
      void refreshConfig()
      void refreshSignStatus()
    })

    const offAccount = window.api.events.onAccount(() => {
      void refreshConfig()
    })

    const offLog = window.api.events.onLog((line) => {
      setLogs((previous) => [...previous.slice(-799), line])
    })

    const offShutdown = window.api.events.onShutdown((state) => {
      setShutdown(state)
    })

    return () => {
      alive = false
      offTask()
      offMagnetTask()
      offSign()
      offAccount()
      offLog()
      offShutdown()
    }
  }, [toast, refreshConfig, refreshSignStatus])

  useEffect(() => {
    if (!shutdown) return undefined
    setClock(Date.now())
    const timer = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [shutdown])

  useEffect(() => {
    if (!config) return undefined
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (): void => {
      const dark = config.app.theme === 'dark' || (config.app.theme === 'system' && media.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    apply()
    if (config.app.theme === 'system') media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [config])

  const navigate = (nextPage: string, keyword?: string): void => {
    if (!NAV.some((item) => item.id === nextPage)) return
    setPage(nextPage as Page)
    if (nextPage === 'search' && keyword !== undefined) {
      setSearchSeed({ keyword, nonce: Date.now() })
    }
  }

  const cancelShutdown = async (): Promise<void> => {
    try {
      await window.api.system.cancelShutdown()
      setShutdown(null)
      toast('已取消电源操作', 'info')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const handleSign = async (): Promise<void> => {
    if (!config) return
    setSigning(true)
    try {
      await window.api.checkin.now()
      await refreshConfig()
      await refreshSignStatus()
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setSigning(false)
    }
  }

  if (!ready || !config) {
    return (
      <div className="splash">
        <div className="splash-logo">Q</div>
        <div className="splash-text">
          <strong>QuarkPilot</strong>
          <span>正在加载本地配置…</span>
        </div>
        <Spinner size={20} />
      </div>
    )
  }

  const activeCount = tasks.filter((task) =>
    ['created', 'saving', 'listing', 'downloading', 'deleting'].includes(task.status)
  ).length
  const magnetActiveCount = magnetTasks.filter((task) =>
    ['queued', 'metadata', 'selecting', 'downloading'].includes(task.status)
  ).length
  const meta = PAGE_META[page]

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">Q</div>
          <div className="brand-text">
            <strong>QuarkPilot</strong>
            <span>夸克资源助手</span>
          </div>
        </div>

        <nav className="nav">
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-item ${page === item.id ? 'is-active' : ''}`}
              onClick={() => navigate(item.id)}
              title={item.label}
            >
              <Icon name={item.icon} size={19} />
              <span>{item.label}</span>
              {item.id === 'tasks' && activeCount > 0 ? <em className="nav-badge">{activeCount}</em> : null}
              {item.id === 'magnetTasks' && magnetActiveCount > 0 ? (
                <em className="nav-badge">{magnetActiveCount}</em>
              ) : null}
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="account-chip" onClick={() => navigate('account')} role="button" tabIndex={0}>
            <div className="account-avatar">{config.account.nickname ? config.account.nickname.slice(0, 1) : 'Q'}</div>
            <div className="account-chip-text">
              <strong>{config.account.nickname || '未连接账号'}</strong>
              <span>{config.account.cookieSet ? 'CK 已配置' : '点击配置 CK'}</span>
            </div>
          </div>
          <div className="sidebar-note">
            {config.app.minimizeToTray ? '关闭窗口后继续在托盘运行' : '关闭窗口将退出应用'}
          </div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <h2>{meta.title}</h2>
            <span>{meta.subtitle}</span>
          </div>
          <div className="topbar-actions">
            <div className={`status-pill ${config.checkin.configured ? 'is-ok' : 'is-warn'}`}>
              <Icon name={config.checkin.configured ? 'check' : 'alert'} size={14} />
              {config.checkin.configured ? '自动签到已配置' : '签到参数未配置'}
            </div>
            <Button variant="ghost" size="sm" icon="search" onClick={() => navigate('search')}>
              新建下载
            </Button>
          </div>
        </header>

        <div className="content">
          {shutdown ? (
            <div className="notice notice-warn shutdown-banner">
              <Icon name="alert" size={16} />
              <span>
                全部任务已完成，系统将在 {Math.max(0, Math.ceil((shutdown.executeAt - clock) / 1000))} 秒后
                {POWER_LABEL[shutdown.action]}。
              </span>
              <Button variant="outline" size="sm" onClick={() => void cancelShutdown()}>
                取消{POWER_LABEL[shutdown.action]}
              </Button>
            </div>
          ) : null}
          {page === 'dashboard' ? (
            <Dashboard
              config={config}
              tasks={tasks}
              signStatus={signStatus}
              signing={signing}
              onSign={() => void handleSign()}
              onNavigate={navigate}
            />
          ) : null}

          {page === 'search' ? (
            <SearchPage
              key={searchSeed.nonce}
              config={config}
              initialKeyword={searchSeed.keyword}
              onTaskCreated={() => {
                void reloadTasks()
                navigate('tasks')
              }}
            />
          ) : null}

          {page === 'magnet' ? (
            <MagnetPage
              config={config}
              onConfigChanged={setConfig}
              onTaskCreated={(taskId) => {
                setMagnetFocusId(taskId)
                setPage('magnetTasks')
              }}
              onOpenDownloads={() => setPage('magnetTasks')}
            />
          ) : null}

          {page === 'magnetTasks' ? (
            <MagnetDownloadsPage
              config={config}
              focusTaskId={magnetFocusId}
              onFocusHandled={() => setMagnetFocusId('')}
              onGoSearch={() => setPage('magnet')}
            />
          ) : null}

          {page === 'tasks' ? (
            <TasksPage
              tasks={tasks}
              memberType={config.account.memberType}
              connections={config.download.connections}
              onRefresh={() => void reloadTasks()}
              onConfigChanged={setConfig}
            />
          ) : null}

          {page === 'account' ? (
            <AccountPage
              config={config}
              signStatus={signStatus}
              onConfigChanged={(next) => {
                setConfig(next)
                void refreshSignStatus()
              }}
            />
          ) : null}

          {page === 'settings' ? (
            <SettingsPage
              config={config}
              onConfigChanged={(next) => {
                setConfig(next)
                void refreshSignStatus()
              }}
            />
          ) : null}

          {page === 'logs' ? (
            <LogsPage
              logs={logs}
              onClear={() => setLogs([])}
              onRefresh={() => {
                void window.api.logs.list().then((list) => setLogs(list.slice(-800)))
              }}
            />
          ) : null}
        </div>
      </main>
    </div>
  )
}

export default function App(): ReactNode {
  return (
    <ToastProvider>
      <AppShell />
    </ToastProvider>
  )
}
