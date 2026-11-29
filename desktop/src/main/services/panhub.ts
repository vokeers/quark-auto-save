import type { ResolvedShare, SearchResult } from '../../shared/types'

const WX_AUTH_BASE = 'https://wx-auth.shenzjd.com'
const PANHUB_AUD = 'panhub.shenzjd.com'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

interface PanHubTicket {
  ticket: string
  exp: number
}

interface PanHubOptions {
  base: string
  getTicket: () => PanHubTicket
  setTicket: (ticket: string, exp: number) => void
}

export interface PanHubSearchEvent {
  type: 'chunk' | 'done' | 'error'
  results: SearchResult[]
  total: number
  message?: string
  safeMode?: boolean
}

interface RawPanHubItem {
  url?: string
  tid?: string
  note?: string
  password?: string
  datetime?: string
  score?: number
}

function normalizeItem(item: RawPanHubItem): SearchResult | null {
  const tid = String(item.tid || '')
  const title = String(item.note || '').trim()
  // 客户端解析依赖 tid；没有 tid 的结果无法打开，直接丢弃避免出现点不开的条目
  if (!tid) return null
  return {
    tid,
    title: title || '未命名资源',
    url: String(item.url || ''),
    password: String(item.password || ''),
    datetime: String(item.datetime || ''),
    score: typeof item.score === 'number' ? item.score : 0
  }
}

function mergeResults(previous: SearchResult[], incoming: SearchResult[]): SearchResult[] {
  const map = new Map<string, SearchResult>()
  for (const item of previous) map.set(item.tid || item.url, item)
  for (const item of incoming) map.set(item.tid || item.url, item)
  return [...map.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return String(b.datetime).localeCompare(String(a.datetime))
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class PanHubClient {
  private readonly base: string
  private readonly options: PanHubOptions
  private readonly resolveCache = new Map<string, ResolvedShare>()

  constructor(options: PanHubOptions) {
    this.options = options
    this.base = options.base.replace(/\/+$/, '')
  }

  private headers(accept = 'application/json'): Record<string, string> {
    return {
      accept,
      'content-type': 'application/json',
      'user-agent': UA,
      referer: `${this.base}/`
    }
  }

  private async ensureTicket(force = false): Promise<string> {
    const current = this.options.getTicket()
    if (!force && current.ticket && current.exp > Date.now() + 60_000) return current.ticket

    const res = await fetch(`${WX_AUTH_BASE}/api/auth/anon`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ aud: PANHUB_AUD }),
      signal: AbortSignal.timeout(20000)
    })
    if (!res.ok) throw new Error(`PanHub 票据获取失败（HTTP ${res.status}）`)
    const data = (await res.json()) as { ticket?: string; expiresIn?: number }
    if (!data.ticket) throw new Error('PanHub 票据获取失败：响应缺少 ticket')
    const expiresIn = Number(data.expiresIn) || 15 * 24 * 3600
    this.options.setTicket(data.ticket, Date.now() + expiresIn * 1000)
    return data.ticket
  }

  async search(
    keyword: string,
    onEvent: (event: PanHubSearchEvent) => void,
    signal: AbortSignal
  ): Promise<void> {
    const term = keyword.trim()
    if (!term) throw new Error('请输入搜索关键词')

    let ticket = await this.ensureTicket()
    let lastResults: SearchResult[] = []
    let lastSafeMode = false

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const url = new URL(`${this.base}/api/search.stream`)
      url.searchParams.set('kw', term)
      url.searchParams.set('cat', 'quark')
      url.searchParams.set('at', ticket)

      const timeoutSignal = AbortSignal.timeout(120000)
      const combined = AbortSignal.any ? AbortSignal.any([signal, timeoutSignal]) : signal
      const res = await fetch(url, {
        headers: this.headers('text/event-stream'),
        signal: combined
      })

      if (res.status === 401) {
        await res.body?.cancel()
        ticket = await this.ensureTicket(true)
        continue
      }
      if (res.status === 429) {
        await res.body?.cancel()
        if (attempt === 0) {
          // 匿名票据被限流时换一张新票重试（额度按票据计算）
          ticket = await this.ensureTicket(true)
          await sleep(600)
          continue
        }
        throw new Error('PanHub 搜索太频繁或今日额度已用完，请稍后再试')
      }
      if (!res.ok || !res.body) {
        throw new Error(`PanHub 搜索失败（HTTP ${res.status}）`)
      }

      let doneSent = false
      let hadError = false
      let hadUsable = false
      let hadProtected = false

      const handleBlock = (block: string): void => {
        const eventName = block.match(/^event:\s*(.+)$/m)?.[1]?.trim() || 'message'
        const dataText = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!dataText) return

        let payload: Record<string, unknown>
        try {
          payload = JSON.parse(dataText) as Record<string, unknown>
        } catch {
          return
        }

        if (eventName === 'chunk' || eventName === 'done') {
          const merged = payload.merged as Record<string, RawPanHubItem[]> | undefined
          const quarkItems = merged?.quark ?? []
          const normalized = quarkItems
            .map((item) => normalizeItem(item))
            .filter((item): item is SearchResult => Boolean(item))
          if (normalized.some((item) => item.url || !item.title.includes('资源已被保护'))) {
            hadUsable = true
          } else if (normalized.length) {
            hadProtected = true
          }
          lastResults = mergeResults(lastResults, normalized)
          lastSafeMode = Boolean(payload.safeMode)
          onEvent({
            type: 'chunk',
            results: lastResults,
            total: lastResults.length,
            safeMode: lastSafeMode
          })
          if (eventName === 'done') {
            doneSent = true
            onEvent({
              type: 'done',
              results: lastResults,
              total: lastResults.length,
              safeMode: lastSafeMode
            })
          }
        } else if (eventName === 'error') {
          hadError = true
          const message = typeof payload.message === 'string' ? payload.message : 'PanHub 搜索异常'
          onEvent({ type: 'error', results: lastResults, total: lastResults.length, message })
        }
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        buffer = buffer.replace(/\r\n/g, '\n')
        let index = buffer.indexOf('\n\n')
        while (index >= 0) {
          const block = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          handleBlock(block)
          index = buffer.indexOf('\n\n')
        }
      }
      if (buffer.trim()) handleBlock(buffer)
      if (!doneSent && !hadError) {
        onEvent({
          type: 'done',
          results: lastResults,
          total: lastResults.length,
          safeMode: lastSafeMode
        })
      }

      // 只有“拿到了结果但全是保护占位”才值得换票重试；0 条结果属于正常空搜索
      if (hadProtected && !hadUsable && attempt === 0) {
        await sleep(300)
        ticket = await this.ensureTicket(true)
        continue
      }
      return
    }
    throw new Error('PanHub 票据校验失败，请稍后重试')
  }

  async resolve(tid: string, keyword: string): Promise<ResolvedShare> {
    if (!tid) throw new Error('该搜索结果缺少资源 ID，请换一条结果')
    const cached = this.resolveCache.get(tid)
    if (cached) return cached

    let ticket = await this.ensureTicket()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const res = await fetch(`${this.base}/api/transfer`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({ id: tid, term: keyword, at: ticket }),
        signal: AbortSignal.timeout(90000)
      })
      if (res.status === 401) {
        await res.body?.cancel()
        ticket = await this.ensureTicket(true)
        continue
      }
      if (res.status === 429) {
        await res.body?.cancel()
        if (attempt === 0) {
          ticket = await this.ensureTicket(true)
          await sleep(600)
          continue
        }
        throw new Error('PanHub 解析太频繁或今日额度已用完，请稍后再试')
      }
      if (!res.ok) throw new Error(`PanHub 解析失败（HTTP ${res.status}）`)

      const json = (await res.json()) as {
        code?: number
        message?: string
        data?: {
          dead?: boolean
          limited?: boolean
          message?: string
          share_url?: string
          url?: string
          passcode?: string
          name?: string
          fallback?: boolean
          kind?: string
        }
      }
      const data = json.data
      if (data?.dead) throw new Error(data.message || '该资源已失效')
      if (data?.limited) throw new Error(data.message || 'PanHub 今日解析额度已用完，请换个结果或稍后再试')
      const shareUrl = data?.share_url || data?.url || ''
      if (!shareUrl) throw new Error(data?.message || json.message || '未能获取到分享链接')
      const fallback = Boolean(data?.fallback)
      const message =
        fallback && data?.kind === 'daily_budget'
          ? 'PanHub 今日解析额度已用完，返回的是备用资源链接（可能不是所选条目）'
          : data?.message
      const resolved: ResolvedShare = {
        shareUrl,
        passcode: data?.passcode || '',
        name: data?.name || '',
        fallback,
        message
      }
      this.resolveCache.set(tid, resolved)
      return resolved
    }
    throw new Error('PanHub 解析失败，请稍后重试')
  }
}
