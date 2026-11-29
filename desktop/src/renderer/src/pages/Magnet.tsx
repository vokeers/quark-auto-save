import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  MagnetBaseInfo,
  MagnetCandidate,
  MagnetItem,
  MagnetSearchFilters,
  MagnetSearchResult,
  PublicConfig
} from '../../../shared/types'
import { Badge, Button, Card, EmptyState, Spinner, useToast } from '../components/ui'
import { Icon } from '../components/Icons'
import { formatDateTime } from '../utils'

interface MagnetPageProps {
  config: PublicConfig
  onConfigChanged: (config: PublicConfig) => void
  onTaskCreated: (taskId: string) => void
  onOpenDownloads: () => void
}

const DEFAULT_FILTERS: MagnetSearchFilters = {
  category: 0,
  order: 0,
  dateRange: '',
  minSize: '',
  maxSize: '',
  ext: ''
}

const CATEGORY_OPTIONS = [
  { value: 0, label: '全部' },
  { value: 1, label: '影视' },
  { value: 2, label: '音乐' },
  { value: 3, label: '图像' },
  { value: 4, label: '文档书籍' },
  { value: 5, label: '压缩文件' },
  { value: 6, label: '安装包' },
  { value: 7, label: '其他' }
]

const ORDER_OPTIONS = [
  { value: 0, label: '相关度' },
  { value: 2, label: '最新添加' },
  { value: 1, label: '体积最大' },
  { value: 3, label: '热度' },
  { value: 4, label: '最近发现' }
]

const DATE_OPTIONS = [
  { value: '', label: '全部时间' },
  { value: 'day', label: '24小时' },
  { value: 'week', label: '7天' },
  { value: 'month', label: '30天' },
  { value: 'year', label: '1年' },
  { value: 'year3', label: '3年' },
  { value: 'year5', label: '5年' }
]

const SIZE_OPTIONS = [
  { value: 'all', label: '不限大小', min: '', max: '' },
  { value: 'lt100mb', label: '小于100MB', min: '', max: '100mb' },
  { value: '100mb-500mb', label: '100MB-500MB', min: '100mb', max: '500mb' },
  { value: '500mb-1gb', label: '500MB-1GB', min: '500mb', max: '1gb' },
  { value: '1gb-5gb', label: '1GB-5GB', min: '1gb', max: '5gb' },
  { value: 'gt5gb', label: '大于5GB', min: '5gb', max: '' },
  { value: 'custom', label: '自定义', min: '', max: '' }
]

const SOURCE_LABEL: Record<MagnetCandidate['source'], string> = {
  current: '当前时段',
  previous: '上一时段',
  manual: '手动',
  cached: '缓存'
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    // 回退到旧版复制命令
  }
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  const ok = document.execCommand('copy')
  document.body.removeChild(area)
  if (!ok) throw new Error('复制失败，请手动选择磁力链接')
}

export function MagnetPage({
  config,
  onConfigChanged,
  onTaskCreated,
  onOpenDownloads
}: MagnetPageProps): ReactNode {
  const toast = useToast()
  const [baseInfo, setBaseInfo] = useState<MagnetBaseInfo | null>(null)
  const [baseLoading, setBaseLoading] = useState(true)
  const [refreshingBase, setRefreshingBase] = useState(false)
  const [showCandidates, setShowCandidates] = useState(false)
  const [manualInput, setManualInput] = useState(config.magnet.manualBase)
  const [manualBusy, setManualBusy] = useState(false)

  const [keyword, setKeyword] = useState('')
  const [lastQuery, setLastQuery] = useState('')
  const [page, setPage] = useState(1)
  const [result, setResult] = useState<MagnetSearchResult | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [appliedFilters, setAppliedFilters] = useState<MagnetSearchFilters>(DEFAULT_FILTERS)
  const [category, setCategory] = useState(DEFAULT_FILTERS.category)
  const [order, setOrder] = useState(DEFAULT_FILTERS.order)
  const [dateRange, setDateRange] = useState(DEFAULT_FILTERS.dateRange)
  const [sizePreset, setSizePreset] = useState('all')
  const [minSize, setMinSize] = useState('')
  const [maxSize, setMaxSize] = useState('')
  const [ext, setExt] = useState('')
  const [blockAdult, setBlockAdult] = useState(config.magnet.blockAdult)

  const [busyHash, setBusyHash] = useState('')

  const magnetCacheRef = useRef(new Map<string, string>())

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const info = await window.api.magnet.base()
        if (alive) setBaseInfo(info)
      } catch (error) {
        if (alive) toast(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        if (alive) setBaseLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [toast])

  useEffect(() => {
    if (baseInfo) setManualInput(baseInfo.manualBase)
  }, [baseInfo?.manualBase])

  useEffect(() => {
    setBlockAdult(config.magnet.blockAdult)
  }, [config.magnet.blockAdult])

  const activeBase = baseInfo?.base || result?.base || config.magnet.base

  const applyBaseInfo = async (info: MagnetBaseInfo): Promise<void> => {
    setBaseInfo(info)
    setShowCandidates(true)
    try {
      onConfigChanged(await window.api.config.get())
    } catch {
      // 忽略配置刷新失败
    }
  }

  const refreshBase = async (): Promise<void> => {
    setRefreshingBase(true)
    try {
      const info = await window.api.magnet.refreshBase(true)
      await applyBaseInfo(info)
      if (info.base) toast(`入口已更新：${info.base.replace(/^https?:\/\//, '')}`, 'success')
      else toast(info.error || '没有找到可用入口', 'error')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setRefreshingBase(false)
    }
  }

  const useManualBase = async (): Promise<void> => {
    const url = manualInput.trim()
    if (!url) {
      toast('请填写手动入口地址', 'warn')
      return
    }
    setManualBusy(true)
    try {
      const info = await window.api.magnet.useBase(url)
      await applyBaseInfo(info)
      if (info.base) toast(`当前入口：${info.base.replace(/^https?:\/\//, '')}`, 'success')
      else toast(info.error || '手动入口不可用', 'error')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setManualBusy(false)
    }
  }

  const clearManualBase = async (): Promise<void> => {
    setManualBusy(true)
    try {
      const updated = await window.api.config.update({ magnet: { manualBase: '' } })
      onConfigChanged(updated)
      setManualInput('')
      const info = await window.api.magnet.refreshBase(true)
      setBaseInfo(info)
      setShowCandidates(true)
      toast('已恢复自动解算', info.base ? 'success' : 'warn')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setManualBusy(false)
    }
  }

  const currentFilters = (): MagnetSearchFilters => ({
    category,
    order,
    dateRange,
    minSize: minSize.trim(),
    maxSize: maxSize.trim(),
    ext: ext.trim(),
    blockAdult
  })

  const runSearch = async (
    term: string,
    targetPage: number,
    filters: MagnetSearchFilters
  ): Promise<void> => {
    const text = term.trim()
    if (!text) {
      toast('请输入搜索关键词', 'warn')
      return
    }
    setSearching(true)
    setSearchError('')
    setAppliedFilters(filters)
    if (targetPage === 1) setResult(null)
    try {
      const data = await window.api.magnet.search(text, targetPage, filters)
      setResult(data)
      setLastQuery(text)
      setPage(targetPage)
      setBaseInfo((previous) => (previous ? { ...previous, base: data.base, error: undefined } : previous))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setSearchError(message)
      try {
        const info = await window.api.magnet.refreshBase(true)
        setBaseInfo(info)
        setShowCandidates(true)
        if (info.base) toast('原入口不可用，已重新解算地址公报', 'info')
      } catch {
        // 入口重新解算失败时保留原始搜索错误
      }
    } finally {
      setSearching(false)
    }
  }

  const applyFilters = (): void => {
    if (!lastQuery) {
      toast('先输入关键词搜索，再应用筛选条件', 'info')
      return
    }
    void runSearch(lastQuery, 1, currentFilters())
  }

  const resetFilters = (): void => {
    setCategory(DEFAULT_FILTERS.category)
    setOrder(DEFAULT_FILTERS.order)
    setDateRange(DEFAULT_FILTERS.dateRange)
    setSizePreset('all')
    setMinSize('')
    setMaxSize('')
    setExt('')
    setBlockAdult(config.magnet.blockAdult)
    if (lastQuery) {
      void runSearch(lastQuery, 1, { ...DEFAULT_FILTERS, blockAdult: config.magnet.blockAdult })
    }
  }

  const applySizePreset = (value: string): void => {
    setSizePreset(value)
    const preset = SIZE_OPTIONS.find((option) => option.value === value)
    if (preset && value !== 'custom') {
      setMinSize(preset.min)
      setMaxSize(preset.max)
    }
  }

  const toggleBlockAdult = (checked: boolean): void => {
    setBlockAdult(checked)
    if (!lastQuery || searching) return
    void runSearch(lastQuery, 1, { ...appliedFilters, blockAdult: checked })
  }

  const getMagnet = async (item: MagnetItem): Promise<string> => {
    const cached = magnetCacheRef.current.get(item.hash)
    if (cached) return cached
    const detail = await window.api.magnet.detail(item.hash)
    magnetCacheRef.current.set(item.hash, detail.magnet)
    return detail.magnet
  }

  const download = async (item: MagnetItem): Promise<void> => {
    setBusyHash(item.hash)
    try {
      const task = await window.api.magnetTasks.create({
        hash: item.hash,
        title: item.title
      })
      if (task.status === 'failed') {
        toast(
          task.error
            ? `该资源此前下载失败：${task.error}`
            : '该资源此前下载失败，磁力可能已失效，建议换一个资源',
          'warn'
        )
      } else if (task.status === 'completed') {
        toast('该资源已在下载列表中，且已经下载完成', 'info')
      } else if (task.status === 'selecting') {
        toast('元数据已就绪，请选择要下载的文件', 'success')
      } else if (task.status === 'metadata') {
        toast('已加入磁力下载，正在获取元数据…', 'success')
      } else {
        toast('该资源已在下载列表中，已定位到任务', 'info')
      }
      onTaskCreated(task.id)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyHash('')
    }
  }

  const copyMagnet = async (item: MagnetItem): Promise<void> => {
    setBusyHash(item.hash)
    try {
      await copyText(await getMagnet(item))
      toast('磁力链接已复制', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyHash('')
    }
  }

  const openWithSystem = async (item: MagnetItem): Promise<void> => {
    setBusyHash(item.hash)
    try {
      await window.api.magnet.openSystem(await getMagnet(item))
      toast('已交给系统磁力客户端', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusyHash('')
    }
  }

  const resolvedLabel = baseInfo?.resolvedAt
    ? formatDateTime(new Date(baseInfo.resolvedAt).toISOString())
    : ''
  const appliedOrderLabel =
    ORDER_OPTIONS.find((option) => option.value === appliedFilters.order)?.label || '相关度'
  const filteredAdult = result?.filteredAdult ?? 0

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>磁力搜索</h1>
          <p>地址公报自动解算入口，支持分类、相关度/热度排序、时间、大小和扩展名筛选；默认屏蔽成人内容，选中后由内置 BT 引擎下载。</p>
        </div>
        <div className="page-actions">
          <Button variant="outline" size="sm" icon="download" onClick={onOpenDownloads}>
            磁力下载
          </Button>
          <Button variant="ghost" size="sm" icon="refresh" loading={refreshingBase} onClick={() => void refreshBase()}>
            重新检测入口
          </Button>
        </div>
      </div>

      <Card
        title="搜索入口"
        subtitle="每 30 分钟轮换镜像；搜索或详情失败会自动回到地址公报重新选择"
        actions={
          <Button size="sm" variant="ghost" icon="external" onClick={() => void window.api.app.openExternal('https://xn--tfro3sa1590a.com/')}>
            地址公报
          </Button>
        }
      >
        <div className="magnet-base-row">
          <div className="magnet-base-current">
            <span className="magnet-base-label">当前入口</span>
            {baseLoading ? (
              <span className="magnet-base-loading">
                <Spinner size={14} /> 正在读取地址公报…
              </span>
            ) : activeBase ? (
              <code className="magnet-base-url">{activeBase}</code>
            ) : (
              <span className="danger-text">未解算到可用入口</span>
            )}
            {baseInfo?.error && !baseLoading ? <span className="magnet-base-error">{baseInfo.error}</span> : null}
          </div>
          <div className="magnet-manual-row">
            <input
              className="input"
              value={manualInput}
              onChange={(event) => setManualInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !manualBusy) void useManualBase()
              }}
              placeholder="手动入口（可选），例如 https://xxxx.6665087.xyz"
            />
            <Button variant="outline" size="sm" loading={manualBusy} onClick={() => void useManualBase()}>
              使用
            </Button>
            {baseInfo?.manualBase ? (
              <Button variant="ghost" size="sm" disabled={manualBusy} onClick={() => void clearManualBase()}>
                恢复自动
              </Button>
            ) : null}
          </div>
        </div>

        <div className="magnet-base-foot">
          <span className="muted small">
            {baseInfo
              ? `候选 ${baseInfo.candidates.length} 个 · 解算于 ${resolvedLabel}${baseInfo.manualBase ? ' · 手动入口优先' : ''}`
              : '正在读取地址公报…'}
          </span>
          <button type="button" className="link-btn" onClick={() => setShowCandidates((value) => !value)}>
            {showCandidates ? '收起候选' : '查看候选'}
          </button>
        </div>

        {showCandidates && baseInfo?.candidates.length ? (
          <div className="magnet-candidates">
            {baseInfo.candidates.map((candidate) => (
              <div key={candidate.url} className="magnet-candidate">
                <span className={`candidate-dot ${candidate.ok ? 'is-ok' : 'is-bad'}`} />
                <div className="candidate-main">
                  <strong>{candidate.host}</strong>
                  <span>
                    {SOURCE_LABEL[candidate.source]} · {candidate.code ? `${candidate.code}.` : ''}
                    {candidate.domain}
                  </span>
                </div>
                <span className="candidate-latency">
                  {candidate.ok ? `${candidate.latencyMs ?? 0}ms` : candidate.error || '不可用'}
                </span>
                {candidate.url === activeBase ? <Badge tone="info">当前</Badge> : null}
                <Badge tone={candidate.ok ? 'success' : 'danger'}>{candidate.ok ? '可用' : '失败'}</Badge>
              </div>
            ))}
          </div>
        ) : null}
      </Card>

      <Card className="search-card">
        <div className="search-bar">
          <Icon name="search" size={20} />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !searching) void runSearch(keyword, 1, currentFilters())
            }}
            placeholder="输入关键词，例如：流浪地球、4K 纪录片、无损音乐…"
            autoFocus
          />
          <Button
            variant="primary"
            size="sm"
            icon="search"
            loading={searching}
            onClick={() => void runSearch(keyword, 1, currentFilters())}
          >
            搜索
          </Button>
        </div>

        <div className="magnet-filter-grid">
          <label className="magnet-filter">
            <span>分类</span>
            <select className="input select" value={category} onChange={(event) => setCategory(Number(event.target.value))}>
              {CATEGORY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="magnet-filter">
            <span>排序</span>
            <select className="input select" value={order} onChange={(event) => setOrder(Number(event.target.value))}>
              {ORDER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="magnet-filter">
            <span>添加时间</span>
            <select className="input select" value={dateRange} onChange={(event) => setDateRange(event.target.value)}>
              {DATE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="magnet-filter">
            <span>文件大小</span>
            <select className="input select" value={sizePreset} onChange={(event) => applySizePreset(event.target.value)}>
              {SIZE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="magnet-filter is-narrow">
            <span>最小体积</span>
            <input
              className="input"
              value={minSize}
              onChange={(event) => {
                setMinSize(event.target.value)
                setSizePreset('custom')
              }}
              placeholder="100MB"
            />
          </label>
          <label className="magnet-filter is-narrow">
            <span>最大体积</span>
            <input
              className="input"
              value={maxSize}
              onChange={(event) => {
                setMaxSize(event.target.value)
                setSizePreset('custom')
              }}
              placeholder="20GB"
            />
          </label>
          <label className="magnet-filter is-narrow">
            <span>扩展名</span>
            <input
              className="input"
              value={ext}
              onChange={(event) => setExt(event.target.value)}
              placeholder="mp4 / zip"
            />
          </label>
          <label className="magnet-adult-filter" title="默认开启；取消勾选后会自动刷新当前搜索结果">
            <span className="checkbox">
              <input
                type="checkbox"
                checked={blockAdult}
                disabled={searching}
                onChange={(event) => toggleBlockAdult(event.target.checked)}
              />
              <span />
            </span>
            <span>屏蔽成人内容</span>
          </label>
          <div className="magnet-filter-actions">
            <Button size="sm" variant="subtle" icon="check" onClick={applyFilters}>
              应用筛选
            </Button>
            <Button size="sm" variant="ghost" icon="refresh" onClick={resetFilters}>
              重置
            </Button>
          </div>
        </div>

        <div className="search-meta">
          <span>
            {searching ? (
              <>
                <Spinner size={13} /> 正在搜索磁力资源…
              </>
            ) : result ? (
              `站点共 ${result.total} 条${filteredAdult ? ` · 本页已屏蔽 ${filteredAdult} 条成人内容` : ''} · 按${appliedOrderLabel}排序 · 第 ${result.page} 页`
            ) : (
              '输入关键词开始搜索'
            )}
          </span>
          <span className="muted magnet-meta-base">
            {result ? `用时 ${result.elapsedMs}ms · ${activeBase}` : '默认按相关度排序，入口失效会自动重新解算'}
          </span>
        </div>
        {searchError ? (
          <div className="notice notice-danger">
            <Icon name="alert" size={16} />
            <span>{searchError}</span>
            <Button size="sm" variant="ghost" icon="refresh" loading={refreshingBase} onClick={() => void refreshBase()}>
              重新检测入口
            </Button>
          </div>
        ) : null}
      </Card>

      <Card
        className="magnet-result-pane"
        title="搜索结果"
        subtitle={
          result
            ? `站点共 ${result.total} 条${filteredAdult ? ` · 本页屏蔽 ${filteredAdult} 条` : ''} · 按${appliedOrderLabel}排序 · 第 ${result.page} 页`
            : '默认按相关度排序'
        }
        actions={
          result ? (
            <div className="magnet-pagination">
              <Button
                size="sm"
                variant="ghost"
                disabled={searching || page <= 1}
                onClick={() => void runSearch(lastQuery, page - 1, appliedFilters)}
              >
                上一页
              </Button>
              <span className="muted">第 {page} 页</span>
              <Button
                size="sm"
                variant="ghost"
                disabled={searching || !result.hasMore}
                onClick={() => void runSearch(lastQuery, page + 1, appliedFilters)}
              >
                下一页
              </Button>
            </div>
          ) : null
        }
      >
        {searching && !result ? (
          <div className="search-skeletons">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="skeleton-card">
                <span className="skeleton-line w-80" />
                <span className="skeleton-line w-50" />
              </div>
            ))}
          </div>
        ) : result?.items.length ? (
          <div className="magnet-result-list">
            {result.items.map((item, index) => (
              <div key={item.hash} className="magnet-result">
                <div className="magnet-result-index">{index + 1 + (result.page - 1) * 20}</div>
                <div className="magnet-result-main">
                  <div className="magnet-result-title" title={item.title}>
                    <Badge tone="info">{item.category || '其他'}</Badge>
                    <span>{item.title}</span>
                  </div>
                  <div className="magnet-result-meta">
                    <span>{item.size || '大小未知'}</span>
                    {item.addedAt ? <span>添加于 {item.addedAt}</span> : null}
                    <span className="hash-chip" title={item.hash}>
                      {item.hash.slice(0, 12)}…
                    </span>
                  </div>
                </div>
                <div className="magnet-result-actions">
                  <Button
                    size="sm"
                    variant="primary"
                    icon="download"
                    loading={busyHash === item.hash}
                    onClick={() => void download(item)}
                  >
                    下载
                  </Button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="复制磁力链接"
                    disabled={busyHash === item.hash}
                    onClick={() => void copyMagnet(item)}
                  >
                    <Icon name="copy" size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="用系统磁力客户端打开"
                    disabled={busyHash === item.hash}
                    onClick={() => void openWithSystem(item)}
                  >
                    <Icon name="external" size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : filteredAdult ? (
          <EmptyState
            icon="shield"
            title="本页成人内容已屏蔽"
            description={`当前页有 ${filteredAdult} 条结果被默认过滤。可以翻到下一页，或取消勾选「屏蔽成人内容」后重新搜索。`}
          />
        ) : result ? (
          <EmptyState
            icon="search"
            title="没有找到匹配资源"
            description="换个关键词，或减少筛选条件后再试；入口异常时会自动切换并重试。"
          />
        ) : (
          <EmptyState
            icon="link"
            title="搜索磁力资源"
            description="搜索后会显示资源分类、大小和添加时间；点击「下载」即可用内置 BT 引擎保存到本地。"
          />
        )}
      </Card>

      <div className="footnote">
        <Icon name="alert" size={14} />
        <span>
          磁力资源来自第三方站点，请自行确认内容合法性；下载任务、文件选择与资源状态已移到「磁力下载」菜单。
        </span>
      </div>
    </div>
  )
}
