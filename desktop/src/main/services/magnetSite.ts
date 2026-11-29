import type {
  MagnetBaseInfo,
  MagnetCandidate,
  MagnetSearchFilters,
  MagnetSearchResult
} from '../../shared/types'
import type { ConfigStore } from '../config'
import { logger } from '../logger'
import { isAdultMagnetTitle } from './magnetFilter'
import {
  buildCandidates,
  buildMagnet,
  isNoResultSearchPage,
  parseBulletinConfig,
  parseDetailMagnet,
  parseSearchPage
} from './magnetParse'

/** 地址公报页（每 30 分钟轮换子域名入口） */
const BULLETIN_URL = 'https://xn--tfro3sa1590a.com/'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const REQUEST_TIMEOUT = 15000
const PROBE_TIMEOUT = 8000
const BASE_TTL = 20 * 60 * 1000
const MIN_GAP = 250

const CATEGORIES = new Set([0, 1, 2, 3, 4, 5, 6, 7])
const ORDERS = new Set([0, 1, 2, 3, 4])
const DATE_RANGES = new Set(['', 'day', 'week', 'month', 'year', 'year3', 'year5'])

const DEFAULT_FILTERS: MagnetSearchFilters = {
  category: 0,
  order: 0,
  dateRange: '',
  minSize: '',
  maxSize: '',
  ext: ''
}

function normalizeFilters(input?: Partial<MagnetSearchFilters>, defaultBlockAdult = true): MagnetSearchFilters {
  const category = Number(input?.category)
  const order = Number(input?.order)
  const dateRange = String(input?.dateRange ?? '')
  const cleanSize = (value: unknown): string => String(value ?? '').trim().slice(0, 24)
  return {
    category: CATEGORIES.has(category) ? category : DEFAULT_FILTERS.category,
    order: ORDERS.has(order) ? order : DEFAULT_FILTERS.order,
    dateRange: DATE_RANGES.has(dateRange) ? dateRange : DEFAULT_FILTERS.dateRange,
    minSize: cleanSize(input?.minSize),
    maxSize: cleanSize(input?.maxSize),
    ext: String(input?.ext ?? '')
      .trim()
      .replace(/^\.+/, '')
      .slice(0, 20),
    blockAdult: typeof input?.blockAdult === 'boolean' ? input.blockAdult : defaultBlockAdult
  }
}

export class MagnetSite {
  private readonly config: ConfigStore
  private lastRequest = 0
  private resolving: Promise<MagnetBaseInfo> | null = null
  private lastInfo: MagnetBaseInfo = {
    base: '',
    candidates: [],
    manualBase: '',
    autoMirror: true,
    resolvedAt: 0
  }

  constructor(config: ConfigStore) {
    this.config = config
  }

  private async throttle(): Promise<void> {
    const wait = MIN_GAP - (Date.now() - this.lastRequest)
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
    this.lastRequest = Date.now()
  }

  private async fetchText(url: string, timeout = REQUEST_TIMEOUT): Promise<{ html: string; finalUrl: string }> {
    await this.throttle()
    const res = await fetch(url, {
      headers: {
        'user-agent': UA,
        'accept-language': 'zh-CN,zh;q=0.9',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeout)
    })
    const html = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (html.includes('Just a moment') || html.includes('cf-challenge')) throw new Error('被 Cloudflare 拦截')
    return { html, finalUrl: res.url }
  }

  private async probe(candidate: MagnetCandidate): Promise<MagnetCandidate> {
    const started = Date.now()
    try {
      const { html } = await this.fetchText(candidate.url, PROBE_TIMEOUT)
      const ok = html.includes('磁力') || html.includes('search')
      return { ...candidate, ok, latencyMs: Date.now() - started, error: ok ? undefined : '页面内容异常' }
    } catch (error) {
      return {
        ...candidate,
        ok: false,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  private async readBulletin() {
    const { html } = await this.fetchText(BULLETIN_URL)
    const config = parseBulletinConfig(html)
    if (!config) throw new Error('地址公报页解析失败（未找到 CONFIG）')
    return config
  }

  /** 解析当前可用入口；force=true 忽略缓存 */
  async resolveBase(force = false): Promise<MagnetBaseInfo> {
    if (this.resolving) return this.resolving
    this.resolving = (async () => {
      const cfg = this.config.get().magnet
      const candidates: MagnetCandidate[] = []

      if (cfg.manualBase) {
        const host = new URL(cfg.manualBase).host
        candidates.push({ url: cfg.manualBase, host, code: 'manual', domain: host, source: 'manual' })
      }

      const cached = cfg.base
      const cacheFresh = Boolean(cached && cfg.baseExpireAt > Date.now())
      if (cached && (cacheFresh || !cfg.autoMirror)) {
        const host = new URL(cached).host
        candidates.push({ url: cached, host, code: 'cache', domain: host, source: 'cached' })
      }

      if (cfg.autoMirror) {
        try {
          const bulletin = await this.readBulletin()
          candidates.push(...buildCandidates(bulletin))
        } catch (error) {
          logger.warn('磁力', `地址公报读取失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }

      const seen = new Set<string>()
      const unique = candidates.filter((item) => {
        if (seen.has(item.url)) return false
        seen.add(item.url)
        return true
      })
      if (!unique.length) {
        const info: MagnetBaseInfo = {
          base: '',
          candidates: [],
          manualBase: cfg.manualBase,
          autoMirror: cfg.autoMirror,
          resolvedAt: Date.now(),
          error: '没有可用候选：请检查网络或手动填写入口'
        }
        this.lastInfo = info
        return info
      }

      if (force || !cacheFresh) logger.info('磁力', `检测 ${unique.length} 个候选入口…`)
      const probed = await Promise.all(unique.map((item) => this.probe(item)))
      const picked =
        probed.find((item) => item.ok && item.source === 'manual') ?? probed.find((item) => item.ok) ?? null

      const info: MagnetBaseInfo = {
        base: picked?.url ?? '',
        candidates: probed,
        manualBase: cfg.manualBase,
        autoMirror: cfg.autoMirror,
        resolvedAt: Date.now(),
        error: picked ? undefined : '所有候选入口都不可用，请稍后重试或手动填写入口'
      }
      this.lastInfo = info
      if (picked) {
        this.config.patch({ magnet: { base: picked.url, baseExpireAt: Date.now() + BASE_TTL } })
        logger.info('磁力', `使用入口 ${picked.host}（${picked.latencyMs ?? 0}ms）`)
      } else {
        logger.warn('磁力', info.error ?? '入口不可用')
      }
      return info
    })().finally(() => {
      this.resolving = null
    })
    return this.resolving
  }

  async getBaseInfo(): Promise<MagnetBaseInfo> {
    const cfg = this.config.get().magnet
    const matchesSettings = this.lastInfo.manualBase === cfg.manualBase && this.lastInfo.autoMirror === cfg.autoMirror
    if (cfg.base && cfg.baseExpireAt > Date.now() && this.lastInfo.base && matchesSettings) return this.lastInfo
    if (this.lastInfo.base && matchesSettings && this.lastInfo.candidates.some((item) => item.ok)) {
      return this.lastInfo
    }
    return this.resolveBase()
  }

  async useBase(url: string): Promise<MagnetBaseInfo> {
    const normalized = url.trim()
    if (!normalized) throw new Error('入口地址不能为空')
    this.config.patch({ magnet: { manualBase: normalized } })
    return this.resolveBase(true)
  }

  private async pickBase(force = false): Promise<string> {
    const cfg = this.config.get().magnet
    if (!force && cfg.base && cfg.baseExpireAt > Date.now()) return cfg.base
    const info = await this.resolveBase(force)
    if (!info.base) throw new Error(info.error ?? '没有可用入口')
    return info.base
  }

  async search(
    keyword: string,
    page = 1,
    inputFilters?: Partial<MagnetSearchFilters>
  ): Promise<MagnetSearchResult> {
    const query = keyword.trim()
    if (!query) throw new Error('请输入搜索关键词')
    const started = Date.now()
    let base = await this.pickBase()
    const pageNo = Math.max(1, Math.round(page))
    const filters = normalizeFilters(inputFilters, this.config.get().magnet.blockAdult)

    const buildUrl = (host: string, no: number): string => {
      const params = new URLSearchParams({ lang: 'zh_CN' })
      if (filters.dateRange) params.set('date_range', filters.dateRange)
      if (filters.minSize) params.set('min_size', filters.minSize)
      if (filters.maxSize) params.set('max_size', filters.maxSize)
      if (filters.ext) params.set('ext', filters.ext)
      // 路径中的第 2 段是分类，第 3 段是排序；3 = 热度（站点默认推荐）
      const path = `/search-${encodeURIComponent(query)}-${filters.category}-${filters.order}-${no}.html`
      return `${host}${path}?${params.toString()}`
    }

    let html = ''
    let finalUrl = ''
    const requestPage = async (host: string): Promise<void> => {
      const res = await this.fetchText(buildUrl(host, pageNo))
      html = res.html
      finalUrl = res.finalUrl
    }

    try {
      await requestPage(base)
    } catch (error) {
      logger.warn(
        '磁力',
        `搜索失败（${base}）：${error instanceof Error ? error.message : String(error)}，自动换入口重试`
      )
      base = await this.pickBase(true)
      await requestPage(base)
    }

    let parsed = parseSearchPage(html)
    if (!parsed.items.length && !isNoResultSearchPage(html)) {
      logger.warn('磁力', `搜索结果页解析异常（${base}），自动切换入口重试`)
      try {
        base = await this.pickBase(true)
        await requestPage(base)
        parsed = parseSearchPage(html)
      } catch (error) {
        logger.warn(
          '磁力',
          `自动切换入口重试失败：${error instanceof Error ? error.message : String(error)}`
        )
      }
    }

    try {
      const origin = new URL(finalUrl).origin
      if (origin && origin !== base) {
        base = origin
        this.config.patch({ magnet: { base: origin, baseExpireAt: Date.now() + BASE_TTL } })
      }
    } catch {
      // 忽略 URL 解析失败
    }

    if (!parsed.items.length && !isNoResultSearchPage(html)) {
      throw new Error('没有解析到搜索结果，站点结构可能已变化')
    }
    const items: typeof parsed.items = []
    let filteredAdult = 0
    for (const item of parsed.items) {
      if (filters.blockAdult && isAdultMagnetTitle(item.title)) {
        filteredAdult += 1
        continue
      }
      items.push(item)
    }
    return {
      items,
      total: parsed.total,
      page: pageNo,
      hasMore: pageNo * 20 < parsed.total,
      base,
      keyword: query,
      elapsedMs: Date.now() - started,
      filteredAdult
    }
  }

  async detail(hash: string): Promise<{ magnet: string; title: string }> {
    const clean = hash.trim().toLowerCase()
    if (!/^[a-f0-9]{40}$/.test(clean)) throw new Error('磁力哈希格式不正确')
    let base = await this.pickBase()
    const fetchDetail = async (host: string): Promise<{ magnet: string; title: string }> => {
      const { html } = await this.fetchText(`${host}/hash/${clean}.html`)
      const title = decodeTitle(html)
      const magnet = parseDetailMagnet(html) || buildMagnet(clean, title)
      return { magnet, title }
    }
    try {
      return await fetchDetail(base)
    } catch (error) {
      logger.warn(
        '磁力',
        `详情失败（${base}）：${error instanceof Error ? error.message : String(error)}，自动换入口重试`
      )
      base = await this.pickBase(true)
      return fetchDetail(base)
    }
  }
}

function decodeTitle(html: string): string {
  const raw = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ''
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/\s*-\s*磁力宝.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}
