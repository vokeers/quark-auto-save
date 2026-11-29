import { useEffect, useState, type ReactNode } from 'react'
import type { AppInfo, DeleteMode, PowerAction, PublicConfig, ThemeMode } from '../../../shared/types'
import { Badge, Button, Card, TextInput, Switch, useToast } from '../components/ui'
import { Icon } from '../components/Icons'
import { formatBytes, formatDateTime } from '../utils'

interface SettingsPageProps {
  config: PublicConfig
  onConfigChanged: (config: PublicConfig) => void
}

export function SettingsPage({ config, onConfigChanged }: SettingsPageProps): ReactNode {
  const toast = useToast()
  const [root, setRoot] = useState(config.download.root)
  const [fileConcurrency, setFileConcurrency] = useState(config.download.fileConcurrency)
  const [connections, setConnections] = useState(config.download.connections)
  const [deleteMode, setDeleteMode] = useState<DeleteMode>(config.download.deleteMode)
  const [shutdownOnComplete, setShutdownOnComplete] = useState(config.download.shutdownOnComplete)
  const [shutdownDelay, setShutdownDelay] = useState(String(config.download.shutdownDelay))
  const [powerAction, setPowerAction] = useState<PowerAction>(config.download.powerAction)
  const [autoLaunch, setAutoLaunch] = useState(config.app.autoLaunch)
  const [minimizeToTray, setMinimizeToTray] = useState(config.app.minimizeToTray)
  const [theme, setTheme] = useState<ThemeMode>(config.app.theme)
  const [panhubBase, setPanhubBase] = useState(config.panhub.base)
  const [magnetManualBase, setMagnetManualBase] = useState(config.magnet.manualBase)
  const [magnetAutoMirror, setMagnetAutoMirror] = useState(config.magnet.autoMirror)
  const [magnetDir, setMagnetDir] = useState(config.magnet.dir)
  const [magnetMaxConcurrent, setMagnetMaxConcurrent] = useState(config.magnet.maxConcurrent)
  const [magnetUploadLimit, setMagnetUploadLimit] = useState(config.magnet.uploadLimit)
  const [magnetSeed, setMagnetSeed] = useState(config.magnet.seedAfterComplete)
  const [magnetBlockAdult, setMagnetBlockAdult] = useState(config.magnet.blockAdult)
  const [saving, setSaving] = useState(false)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [cleaningCloud, setCleaningCloud] = useState(false)

  useEffect(() => {
    setRoot(config.download.root)
    setFileConcurrency(config.download.fileConcurrency)
    setConnections(config.download.connections)
    setDeleteMode(config.download.deleteMode)
    setShutdownOnComplete(config.download.shutdownOnComplete)
    setShutdownDelay(String(config.download.shutdownDelay))
    setPowerAction(config.download.powerAction)
    setAutoLaunch(config.app.autoLaunch)
    setMinimizeToTray(config.app.minimizeToTray)
    setTheme(config.app.theme)
    setPanhubBase(config.panhub.base)
    setMagnetManualBase(config.magnet.manualBase)
    setMagnetAutoMirror(config.magnet.autoMirror)
    setMagnetDir(config.magnet.dir)
    setMagnetMaxConcurrent(config.magnet.maxConcurrent)
    setMagnetUploadLimit(config.magnet.uploadLimit)
    setMagnetSeed(config.magnet.seedAfterComplete)
    setMagnetBlockAdult(config.magnet.blockAdult)
  }, [config])

  useEffect(() => {
    void window.api.app.info().then(setAppInfo).catch(() => undefined)
  }, [])

  const chooseFolder = async (): Promise<void> => {
    const selected = await window.api.config.chooseFolder()
    if (selected) setRoot(selected)
  }

  const chooseMagnetFolder = async (): Promise<void> => {
    const selected = await window.api.config.chooseFolder()
    if (selected) setMagnetDir(selected)
  }

  const save = async (): Promise<void> => {
    if (!magnetDir.trim()) {
      toast('磁力下载目录不能为空', 'warn')
      return
    }
    setSaving(true)
    try {
      const updated = await window.api.config.update({
        download: {
          root: root.trim(),
          fileConcurrency: Number(fileConcurrency),
          connections: Math.max(1, Math.round(Number(connections) || 32)),
          deleteMode,
          shutdownOnComplete,
          shutdownDelay: Math.min(3600, Math.max(0, Math.round(Number(shutdownDelay) || 0))),
          powerAction
        },
        app: {
          autoLaunch,
          minimizeToTray,
          theme
        },
        panhub: {
          base: panhubBase.trim()
        },
        magnet: {
          manualBase: magnetManualBase.trim(),
          autoMirror: magnetAutoMirror,
          dir: magnetDir.trim(),
          maxConcurrent: magnetMaxConcurrent,
          uploadLimit: Math.max(0, Math.round(Number(magnetUploadLimit) || 0)),
          seedAfterComplete: magnetSeed,
          blockAdult: magnetBlockAdult
        }
      })
      onConfigChanged(updated)
      toast('设置已保存', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setSaving(false)
    }
  }

  const cleanCloudCache = async (): Promise<void> => {
    if (
      !window.confirm(
        '确定永久清空 QuarkPilot 的云端临时缓存吗？\n会删除 /QuarkPilot缓存 下的内容及对应回收站记录，不会删除你网盘中的其他文件。'
      )
    ) {
      return
    }
    setCleaningCloud(true)
    try {
      const result = await window.api.tasks.cleanCloudCache()
      const updated = await window.api.config.get()
      onConfigChanged(updated)
      if (result.failedCount > 0) {
        toast(`${result.failedCount} 个缓存目录清理失败，请查看运行日志`, 'error')
      } else if (result.deletedCount === 0) {
        toast('未发现 QuarkPilot 云端缓存', 'info')
      } else {
        const freed = result.freedBytes > 0 ? `，释放 ${formatBytes(result.freedBytes)}` : ''
        toast(`已永久清理 ${result.deletedCount} 个云端缓存目录${freed}`, 'success')
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setCleaningCloud(false)
    }
  }
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>设置</h1>
          <p>下载目录、并发策略、云端清理方式和界面偏好。</p>
        </div>
        <Button variant="primary" icon="check" loading={saving} onClick={() => void save()}>
          保存设置
        </Button>
      </div>

      <div className="grid grid-2">
        <Card title="下载" subtitle="下载目录和并发参数">
          <div className="folder-picker">
            <TextInput
              label="下载根目录"
              value={root}
              onChange={(event) => setRoot(event.target.value)}
              placeholder="例如：D:\\Downloads\\QuarkPilot"
              hint="每个任务会在此目录下创建以资源名命名的子目录。"
            />
            <Button variant="outline" icon="folder" onClick={() => void chooseFolder()}>
              选择
            </Button>
          </div>

          <div className="form-grid two">
            <label className="field">
              <span className="field-label">同时下载文件数</span>
              <select className="input select" value={fileConcurrency} onChange={(event) => setFileConcurrency(Number(event.target.value))}>
                {[1, 2, 3, 4].map((value) => (
                  <option key={value} value={value}>
                    {value} 个
                  </option>
                ))}
              </select>
              <span className="field-hint">建议 2 个，过多可能触发夸克限速。</span>
            </label>
            <label className="field">
              <span className="field-label">每文件连接数</span>
              <input
                className="input"
                type="number"
                min={1}
                value={connections}
                onChange={(event) => setConnections(Number(event.target.value))}
              />
              <span className="field-hint">任意正整数。普通账号按连接限速，连接越多总速度越高；建议先试 48，过高可能触发夸克风控。运行中的任务请到任务页调整。</span>
            </label>
          </div>

          <div className="field">
            <span className="field-label">下载完成后处理云端缓存</span>
            <div className="choice-grid">
              <button
                type="button"
                className={`choice ${deleteMode === 'recycle' ? 'is-active' : ''}`}
                onClick={() => setDeleteMode('recycle')}
              >
                <Icon name="refresh" size={18} />
                <div>
                  <strong>移入回收站（推荐）</strong>
                  <span>可恢复，30 天内可在夸克回收站找回。</span>
                </div>
              </button>
              <button
                type="button"
                className={`choice ${deleteMode === 'permanent' ? 'is-active' : ''}`}
                onClick={() => setDeleteMode('permanent')}
              >
                <Icon name="trash" size={18} />
                <div>
                  <strong>永久删除</strong>
                  <span>直接清理回收站记录，无法恢复。</span>
                </div>
              </button>
            </div>
          </div>
          <div className="field">
            <span className="field-label">下载完成后的电源操作</span>
            <div className="settings-list">
              <div className="settings-row">
                <div>
                  <strong>全部任务完成后执行</strong>
                  <span>只有本次运行中所有任务都成功完成才会触发；存在暂停/失败任务时跳过，倒计时期间开始新任务会自动取消。</span>
                </div>
                <Switch checked={shutdownOnComplete} onChange={setShutdownOnComplete} />
              </div>
              {shutdownOnComplete ? (
                <div className="settings-row">
                  <div>
                    <strong>执行动作与倒计时</strong>
                    <span>睡眠保留内存、唤醒快；休眠写入磁盘后断电，几乎不耗电。0 秒表示立即执行。</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <select
                      className="input select"
                      style={{ width: 92 }}
                      value={powerAction}
                      onChange={(event) => setPowerAction(event.target.value as PowerAction)}
                    >
                      <option value="shutdown">关机</option>
                      <option value="sleep">睡眠</option>
                      <option value="hibernate">休眠</option>
                    </select>
                    <input
                      className="input"
                      type="number"
                      min={0}
                      max={3600}
                      style={{ width: 88 }}
                      value={shutdownDelay}
                      onChange={(event) => setShutdownDelay(event.target.value)}
                    />
                    <span className="muted">秒</span>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </Card>

        <Card title="应用" subtitle="窗口、启动和界面">
          <div className="settings-list">
            <div className="settings-row">
              <div>
                <strong>开机自动启动</strong>
                <span>登录 Windows 后自动打开 QuarkPilot（可最小化到托盘）。</span>
              </div>
              <Switch checked={autoLaunch} onChange={setAutoLaunch} />
            </div>
            <div className="settings-row">
              <div>
                <strong>关闭窗口时最小化到托盘</strong>
                <span>关闭按钮不退出程序，继续后台下载和签到。</span>
              </div>
              <Switch checked={minimizeToTray} onChange={setMinimizeToTray} />
            </div>
            <div className="settings-row">
              <div>
                <strong>界面主题</strong>
                <span>跟随系统，或固定深色/浅色。</span>
              </div>
              <select className="input select compact" value={theme} onChange={(event) => setTheme(event.target.value as ThemeMode)}>
                <option value="system">跟随系统</option>
                <option value="dark">深色</option>
                <option value="light">浅色</option>
              </select>
            </div>
          </div>

          <div className="divider" />

          <div className="row-actions">
            <Button variant="outline" icon="folder" onClick={() => void window.api.config.openUserData()}>
              打开数据目录
            </Button>
            <Badge tone="neutral">v{appInfo?.version || '—'}</Badge>
          </div>
          <p className="muted small">数据目录包含配置、任务记录和日志。CK 已使用系统加密保存。</p>
        </Card>
      </div>

      <Card title="云端缓存清理" subtitle="永久清理 QuarkPilot 在夸克网盘创建的临时缓存">
        <div className="settings-row">
          <div>
            <strong>QuarkPilot 临时缓存</strong>
            <span>
              将永久删除 <code>/QuarkPilot缓存</code> 下的全部内容及对应回收站记录，立即释放容量；不会删除你网盘中的其他文件。
            </span>
            {config.account.totalCapacity > 0 ? (
              <span>
                当前已用 {formatBytes(config.account.useCapacity)} / 总容量 {formatBytes(config.account.totalCapacity)}
              </span>
            ) : null}
          </div>
          <Button
            variant="danger"
            icon="broom"
            loading={cleaningCloud}
            onClick={() => void cleanCloudCache()}
          >
            一键清空云端缓存
          </Button>
        </div>
        <div className="notice notice-warn">
          <Icon name="alert" size={16} />
          <span>运行中的任务需要先暂停；删除后的云端转存内容无法恢复。</span>
        </div>
      </Card>
      <Card title="网盘搜索源" subtitle="PanHub 为第三方聚合搜索，接口可能变化">
        <TextInput
          label="PanHub 地址"
          value={panhubBase}
          onChange={(event) => setPanhubBase(event.target.value)}
          hint="默认 https://panhub.shenzjd.com。修改后需要重新搜索。"
        />
        <div className="settings-row compact-row">
          <div>
            <strong>匿名票据</strong>
            <span>
              {config.panhub.ticketExp > Date.now()
                ? `有效至 ${formatDateTime(new Date(config.panhub.ticketExp).toISOString())}`
                : '尚未获取，将在首次搜索时自动申请'}
            </span>
          </div>
          <Badge tone={config.panhub.ticketExp > Date.now() ? 'success' : 'neutral'} dot>
            {config.panhub.ticketExp > Date.now() ? '有效' : '待获取'}
          </Badge>
        </div>
        <div className="notice notice-warn">
          <Icon name="alert" size={16} />
          <span>
            PanHub 的搜索结果只提供资源 ID，客户端需要调用它的解析接口换取真实分享链接。若解析额度用完，
            可以稍后再试，或在「网盘搜索」里手动粘贴分享链接。
          </span>
        </div>
      </Card>

      <Card
        title="磁力下载"
        subtitle="内置 BT 引擎；入口自动从地址公报解算，失效时自动换站"
        actions={
          <Button
            variant="ghost"
            size="sm"
            icon="external"
            onClick={() => void window.api.app.openExternal('https://xn--tfro3sa1590a.com/')}
          >
            打开地址公报
          </Button>
        }
      >
        <TextInput
          label="手动入口（优先于自动解算）"
          value={magnetManualBase}
          onChange={(event) => setMagnetManualBase(event.target.value)}
          placeholder="留空则只使用自动解算，例如 https://xxxx.6665087.xyz"
          hint="地址公报每 30 分钟轮换子域名；手动入口会优先使用，清空并保存后恢复自动。"
        />
        <div className="folder-picker">
          <TextInput
            label="磁力下载目录"
            value={magnetDir}
            onChange={(event) => setMagnetDir(event.target.value)}
            placeholder="例如：D:\\Downloads\\QuarkPilot\\Magnet"
            hint="每个磁力任务会在此目录下创建以资源名命名的子目录。"
          />
          <Button variant="outline" icon="folder" onClick={() => void chooseMagnetFolder()}>
            选择
          </Button>
        </div>
        <div className="form-grid two">
          <label className="field">
            <span className="field-label">同时下载任务数</span>
            <select
              className="input select"
              value={magnetMaxConcurrent}
              onChange={(event) => setMagnetMaxConcurrent(Number(event.target.value))}
            >
              {[1, 2, 3].map((value) => (
                <option key={value} value={value}>
                  {value} 个
                </option>
              ))}
            </select>
            <span className="field-hint">超出的任务会进入队列，完成一个再补位。</span>
          </label>
          <div className="field">
            <span className="field-label">当前入口</span>
            <code className="magnet-current-inline" title={config.magnet.base}>
              {config.magnet.base || '尚未解算'}
            </code>
            <span className="field-hint">搜索或刷新时会自动探活并更新。</span>
          </div>
        </div>
        <div className="settings-list">
          <div className="settings-row">
            <div>
              <strong>自动解算地址公报</strong>
              <span>读取磁力宝宝「地址公报」页，探活当前与上一时段的镜像入口。</span>
            </div>
            <Switch checked={magnetAutoMirror} onChange={setMagnetAutoMirror} />
          </div>
          <div className="settings-row">
            <div>
              <strong>上传限速</strong>
              <span>单位 KB/s，0 表示不限速；默认 1024 KB/s（1 MB/s）。上传占满上行会拖慢下载，保存后立即对运行中的磁力任务生效。</span>
            </div>
            <div className="row-actions">
              <input
                className="input"
                style={{ width: 110 }}
                type="number"
                min={0}
                value={magnetUploadLimit}
                onChange={(event) => setMagnetUploadLimit(Number(event.target.value))}
              />
              <span className="muted">KB/s</span>
            </div>
          </div>
          <div className="settings-row">
            <div>
              <strong>完成后继续做种</strong>
              <span>关闭时完成即释放 BT 引擎；开启会增加上传流量。</span>
            </div>
            <Switch checked={magnetSeed} onChange={setMagnetSeed} />
          </div>
          <div className="settings-row">
            <div>
              <strong>屏蔽成人内容</strong>
              <span>默认开启；按结果标题关键词粗过滤，可在磁力搜索页临时取消勾选。</span>
            </div>
            <Switch checked={magnetBlockAdult} onChange={setMagnetBlockAdult} />
          </div>
        </div>
        <div className="notice">
          <Icon name="shield" size={16} />
          <span>
            磁力任务与夸克任务共用「全部完成后关机/睡眠/休眠」判断；磁力内容来自第三方站点，请自行确认合法性。
          </span>
        </div>
      </Card>

      <Card title="已知限制" subtitle="避免误以为是客户端 Bug">
        <ul className="help-list">
          <li>夸克签到必须使用手机端 kps / sign / vcode；PC 端 CK 只能转存和下载。</li>
          <li>下载速度受夸克账号类型、资源热度、运营商和 PanHub 解析额度影响。</li>
          <li>下载链接会过期；客户端会在 403/410 时自动重新申请并续传。</li>
          <li>任务记录保存在本机，删除客户端不会删除已下载文件。</li>
          <li>请只下载你有权访问的内容，遵守夸克网盘服务条款。</li>
        </ul>
      </Card>
    </div>
  )
}
