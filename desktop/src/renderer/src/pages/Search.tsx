import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  PublicConfig,
  ResolvedShare,
  SearchResult,
  SelectedItem,
  ShareItem,
  ShareTree,
  Task
} from '../../../shared/types'
import { Badge, Button, Card, EmptyState, ProgressBar, Spinner, TextInput, useToast } from '../components/ui'
import { Icon } from '../components/Icons'
import { formatBytes, formatDateTime, safeTitle } from '../utils'

interface SearchPageProps {
  config: PublicConfig
  initialKeyword?: string
  onTaskCreated: (task: Task) => void
}

export function SearchPage({ config, initialKeyword, onTaskCreated }: SearchPageProps): ReactNode {
  const toast = useToast()
  const [keyword, setKeyword] = useState(initialKeyword || '')
  const [results, setResults] = useState<SearchResult[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [selectedTid, setSelectedTid] = useState('')
  const [resolved, setResolved] = useState<ResolvedShare | null>(null)
  const [share, setShare] = useState<ShareTree | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [children, setChildren] = useState<Record<string, ShareItem[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [folderLoading, setFolderLoading] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Map<string, SelectedItem>>(new Map())
  const [starting, setStarting] = useState(false)
  const [showManual, setShowManual] = useState(false)
  const [manualUrl, setManualUrl] = useState('')
  const [manualPasscode, setManualPasscode] = useState('')
  const [manualLoading, setManualLoading] = useState(false)
  const sessionRef = useRef('')

  useEffect(() => {
    const off = window.api.events.onSearch((progress) => {
      if (sessionRef.current === 'pending') sessionRef.current = progress.sessionId
      if (progress.sessionId !== sessionRef.current) return
      if (progress.type === 'chunk') {
        setResults(progress.results)
        setSearching(true)
      } else if (progress.type === 'done') {
        setResults(progress.results)
        setSearching(false)
        if (!progress.results.length) setSearchError('没有找到夸克资源，换个关键词试试')
      } else if (progress.type === 'error') {
        setSearching(false)
        setSearchError(progress.message || '搜索失败，请稍后重试')
      }
    })
    return off
  }, [])

  useEffect(() => {
    if (initialKeyword) {
      setKeyword(initialKeyword)
      void startSearch(initialKeyword)
    }
    // 只在首次挂载时使用外部带入的关键词
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const resetDetail = (): void => {
    setSelectedTid('')
    setResolved(null)
    setShare(null)
    setDetailError('')
    setSelected(new Map())
    setChildren({})
    setExpanded(new Set())
    setFolderLoading(new Set())
  }

  const startSearch = async (term?: string): Promise<void> => {
    const text = (term ?? keyword).trim()
    if (!text) {
      toast('请输入搜索关键词', 'warn')
      return
    }
    if (sessionRef.current) void window.api.panhub.cancel(sessionRef.current)
    sessionRef.current = 'pending'
    setSearching(true)
    setSearchError('')
    setResults([])
    resetDetail()
    try {
      const sessionId = await window.api.panhub.search(text)
      sessionRef.current = sessionId
    } catch (error) {
      sessionRef.current = ''
      setSearching(false)
      setSearchError(error instanceof Error ? error.message : String(error))
    }
  }

  const cancelSearch = (): void => {
    if (sessionRef.current) void window.api.panhub.cancel(sessionRef.current)
    sessionRef.current = ''
    setSearching(false)
  }

  const toggleFolder = async (item: ShareItem, tree = share): Promise<void> => {
    if (!tree) return
    if (expanded.has(item.fid)) {
      setExpanded((previous) => {
        const next = new Set(previous)
        next.delete(item.fid)
        return next
      })
      return
    }
    setExpanded((previous) => new Set(previous).add(item.fid))
    if (children[item.fid]) return
    setFolderLoading((previous) => new Set(previous).add(item.fid))
    try {
      const list = await window.api.share.list(tree.pwdId, tree.stoken, item.fid)
      setChildren((previous) => ({ ...previous, [item.fid]: list }))
    } catch (error) {
      toast(error instanceof Error ? error.message : '读取文件夹失败', 'error')
    } finally {
      setFolderLoading((previous) => {
        const next = new Set(previous)
        next.delete(item.fid)
        return next
      })
    }
  }

  const openResult = async (result: SearchResult): Promise<void> => {
    setSelectedTid(result.tid)
    setDetailLoading(true)
    setDetailError('')
    setResolved(null)
    setShare(null)
    setSelected(new Map())
    setChildren({})
    setExpanded(new Set())
    setFolderLoading(new Set())
    try {
      const resolvedShare = await window.api.panhub.resolve(result.tid, keyword)
      setResolved(resolvedShare)
      const tree = await window.api.share.open(resolvedShare.shareUrl, resolvedShare.passcode)
      setShare(tree)
      if (tree.items.length === 1 && tree.items[0].dir) {
        void toggleFolder(tree.items[0], tree)
      }
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : String(error))
      setShowManual(true)
    } finally {
      setDetailLoading(false)
    }
  }

  const openManual = async (): Promise<void> => {
    if (!manualUrl.trim()) {
      toast('请粘贴分享链接', 'warn')
      return
    }
    setManualLoading(true)
    setDetailError('')
    setSelectedTid('')
    setResolved(null)
    setShare(null)
    setSelected(new Map())
    setChildren({})
    setExpanded(new Set())
    try {
      const tree = await window.api.share.open(manualUrl.trim(), manualPasscode.trim())
      setShare(tree)
      setShowManual(false)
      if (tree.items.length === 1 && tree.items[0].dir) {
        void toggleFolder(tree.items[0], tree)
      }
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : String(error))
    } finally {
      setManualLoading(false)
    }
  }

  const toggleSelect = (item: ShareItem): void => {
    if (!item.shareFidToken) return
    setSelected((previous) => {
      const next = new Map(previous)
      if (next.has(item.fid)) next.delete(item.fid)
      else next.set(item.fid, { fid: item.fid, shareFidToken: item.shareFidToken, name: item.name, dir: item.dir, size: item.size })
      return next
    })
  }

  const selectedItems = [...selected.values()]
  const selectedBytes = selectedItems.reduce((sum, item) => sum + (item.dir ? 0 : item.size), 0)
  const isNormal = config.account.memberType === 'NORMAL'
  const largeSelected =
    selectedBytes > 1024 ** 3 ||
    selectedItems.some((item) => item.dir || (!item.dir && item.size > 1024 ** 3))
  const selectedResult = results.find((result) => result.tid === selectedTid) || null

  const startTask = async (): Promise<void> => {
    if (!selectedItems.length) {
      toast('请至少选择一个文件或文件夹', 'warn')
      return
    }
    const shareUrl = resolved?.shareUrl || (share ? `https://pan.quark.cn/s/${share.pwdId}` : '')
    if (!shareUrl) {
      toast('分享链接缺失，请重新选择资源', 'error')
      return
    }
    setStarting(true)
    try {
      const title = resolved?.name || share?.title || selectedResult?.title || keyword
      const task = await window.api.tasks.create({
        keyword,
        title,
        shareUrl,
        shareStoken: share?.stoken || '',
        passcode: resolved?.passcode || share?.passcode || '',
        selected: selectedItems
      })
      toast('任务已创建，正在转存到云端缓存', 'success')
      setSelected(new Map())
      onTaskCreated(task)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setStarting(false)
    }
  }

  function renderNode(item: ShareItem, depth: number, parentChecked: boolean): ReactNode {
    const checked = selected.has(item.fid)
    const disabled = parentChecked || !item.shareFidToken
    const isOpen = expanded.has(item.fid)
    return (
      <div key={item.fid} className="tree-branch">
        <div className="tree-row" style={{ paddingLeft: 10 + depth * 22 }}>
          {item.dir ? (
            <button
              type="button"
              className={`tree-chevron ${isOpen ? 'is-open' : ''}`}
              onClick={() => void toggleFolder(item)}
              aria-label={isOpen ? '收起' : '展开'}
            >
              <Icon name="chevron" size={15} />
            </button>
          ) : (
            <span className="tree-chevron-placeholder" />
          )}
          <label className={`checkbox ${disabled ? 'is-disabled' : ''}`}>
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() => toggleSelect(item)}
            />
            <span />
          </label>
          <Icon name={item.dir ? 'folder' : 'file'} size={16} className={item.dir ? 'tree-folder-icon' : 'tree-file-icon'} />
          <span className="tree-name" title={item.name}>
            {item.name}
          </span>
          <span className="tree-size">{item.dir ? (item.size ? formatBytes(item.size) : '文件夹') : formatBytes(item.size)}</span>
        </div>
        {item.dir && isOpen ? (
          folderLoading.has(item.fid) ? (
            <div className="tree-loading" style={{ paddingLeft: 38 + depth * 22 }}>
              <Spinner size={14} /> 正在读取…
            </div>
          ) : (children[item.fid] || []).length ? (
            (children[item.fid] || []).map((child) => renderNode(child, depth + 1, parentChecked || checked))
          ) : (
            <div className="tree-loading" style={{ paddingLeft: 38 + depth * 22 }}>
              空文件夹
            </div>
          )
        ) : null}
      </div>
    )
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>搜索资源</h1>
          <p>搜索源：PanHub · 只显示夸克网盘结果。选中后自动转存并下载。</p>
        </div>
        <div className="page-actions">
          <Button variant="ghost" size="sm" icon="link" onClick={() => setShowManual((value) => !value)}>
            手动粘贴分享链接
          </Button>
        </div>
      </div>

      <Card className="search-card">
        <div className="search-bar">
          <Icon name="search" size={20} />
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !searching) void startSearch()
            }}
            placeholder="输入关键词，例如：空枪、庆余年、电子书…"
            autoFocus
          />
          {searching ? (
            <Button variant="outline" size="sm" icon="x" onClick={cancelSearch}>
              取消
            </Button>
          ) : (
            <Button variant="primary" size="sm" icon="search" onClick={() => void startSearch()}>
              搜索
            </Button>
          )}
        </div>
        <div className="search-meta">
          <span>
            {searching ? (
              <>
                <Spinner size={13} /> 正在从 PanHub 聚合结果…
              </>
            ) : results.length ? (
              `找到 ${results.length} 条夸克结果`
            ) : (
              '输入关键词开始搜索'
            )}
          </span>
          <span className="muted">结果可能因 PanHub 每日额度而减少</span>
        </div>
        {searchError ? (
          <div className="notice notice-danger">
            <Icon name="alert" size={16} />
            <span>{searchError}</span>
            <Button size="sm" variant="ghost" icon="external" onClick={() => void window.api.app.openExternal(`${config.panhub.base}/?q=${encodeURIComponent(keyword)}`)}>
              在 PanHub 打开
            </Button>
          </div>
        ) : null}
      </Card>

      {showManual ? (
        <Card title="手动粘贴分享链接" subtitle="PanHub 解析失败时，可直接使用夸克分享链接">
          <div className="manual-grid">
            <TextInput
              label="分享链接"
              placeholder="https://pan.quark.cn/s/xxxxxxxx"
              value={manualUrl}
              onChange={(event) => setManualUrl(event.target.value)}
            />
            <TextInput
              label="提取码（可选）"
              placeholder="例如：a1b2"
              value={manualPasscode}
              onChange={(event) => setManualPasscode(event.target.value)}
            />
            <div className="manual-action">
              <Button variant="primary" icon="link" loading={manualLoading} onClick={() => void openManual()}>
                打开分享
              </Button>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="search-layout">
        <Card className="result-pane" title="搜索结果" subtitle={`${results.length} 条`}>
          {results.length ? (
            <div className="result-list">
              {results.map((result, index) => {
                const active = selectedTid === result.tid
                const loading = active && detailLoading
                return (
                  <button
                    key={result.tid || `${result.title}-${index}`}
                    type="button"
                    className={`result-item ${active ? 'is-active' : ''}`}
                    onClick={() => void openResult(result)}
                  >
                    <div className="result-top">
                      <span className="result-index">{index + 1}</span>
                      <span className="result-title" title={result.title}>
                        {result.title}
                      </span>
                      {loading ? <Spinner size={14} /> : <Icon name="chevron" size={16} />}
                    </div>
                    <div className="result-meta">
                      <Badge tone="info">夸克</Badge>
                      {result.datetime ? <span>{formatDateTime(result.datetime)}</span> : null}
                      {result.password ? <span>提取码 {result.password}</span> : null}
                    </div>
                  </button>
                )
              })}
            </div>
          ) : searching ? (
            <div className="search-skeletons">
              {[0, 1, 2, 3].map((item) => (
                <div key={item} className="skeleton-card">
                  <span className="skeleton-line w-80" />
                  <span className="skeleton-line w-50" />
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              icon="search"
              title="还没有搜索结果"
              description="输入关键词后，PanHub 的夸克结果会实时出现在这里。"
            />
          )}
        </Card>

        <Card
          className="detail-pane"
          title={resolved?.name || share?.title || '资源详情'}
          subtitle={resolved ? safeTitle(resolved.shareUrl, 70) : share ? `分享标题：${share.title || '未命名'}` : '选择一个搜索结果查看文件'}
          actions={
            resolved ? (
              <Button size="sm" variant="ghost" icon="external" onClick={() => void window.api.app.openExternal(resolved.shareUrl)}>
                打开分享
              </Button>
            ) : null
          }
        >
          {detailLoading ? (
            <div className="detail-loading">
              <Spinner size={28} />
              <span>正在解析 PanHub 资源并读取分享目录…</span>
            </div>
          ) : detailError ? (
            <div className="detail-error">
              <EmptyState
                icon="alert"
                title="资源解析失败"
                description={detailError}
                action={
                  <div className="row-actions">
                    <Button variant="primary" size="sm" icon="link" onClick={() => setShowManual(true)}>
                      手动粘贴链接
                    </Button>
                    <Button variant="ghost" size="sm" icon="refresh" onClick={() => selectedResult && void openResult(selectedResult)}>
                      重试
                    </Button>
                  </div>
                }
              />
            </div>
          ) : share ? (
            <>
              {resolved?.fallback ? (
                <div className="notice notice-warn">
                  <Icon name="alert" size={16} />
                  <span>已回退到备用分享链接：{resolved.message || '资源可直接转存'}</span>
                </div>
              ) : null}
              <div className="tree-toolbar">
                <span className="muted">勾选文件或文件夹；勾选文件夹会保存整个目录。</span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="check"
                  onClick={() => {
                    const all = new Map<string, SelectedItem>()
                    for (const item of share.items) {
                      if (item.shareFidToken) {
                        all.set(item.fid, { fid: item.fid, shareFidToken: item.shareFidToken, name: item.name, dir: item.dir, size: item.size })
                      }
                    }
                    setSelected(all)
                  }}
                >
                  全选根目录
                </Button>
              </div>
              <div className="tree">
                {share.items.length ? (
                  share.items.map((item) => renderNode(item, 0, false))
                ) : (
                  <EmptyState icon="folder" title="分享目录为空" description="分享者可能已删除文件。" />
                )}
              </div>
              {isNormal && largeSelected ? (
                <div className="notice notice-warn">
                  <Icon name="alert" size={16} />
                  <span>
                    当前账号为普通用户，夸克对 1GB 以上大文件/4K 视频通常限速到 200–300KB/s；可在任务页“换节点”，或升级 SVIP。
                  </span>
                </div>
              ) : null}
              <div className="selection-bar">
                <div className="selection-info">
                  <strong>已选 {selectedItems.length} 项</strong>
                  {selectedBytes > 0 ? <span>约 {formatBytes(selectedBytes)}</span> : <span>文件夹大小以实际为准</span>}
                </div>
                <Button variant="primary" icon="download" loading={starting} onClick={() => void startTask()}>
                  开始转存并下载
                </Button>
              </div>
            </>
          ) : (
            <EmptyState
              icon="cloud"
              title="选择左侧资源查看文件"
              description="解析成功后会显示分享目录，你可以只勾选需要的文件。"
              action={
                <Button variant="outline" size="sm" icon="link" onClick={() => setShowManual(true)}>
                  手动粘贴分享链接
                </Button>
              }
            />
          )}
        </Card>
      </div>
    </div>
  )
}
