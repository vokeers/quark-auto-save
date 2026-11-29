import type { MagnetCandidate, MagnetItem } from '../../shared/types'

export const DEFAULT_TRACKERS = [
  // WebSocket tracker：在 UDP/DHT 被封锁的网络里仍可工作
  'wss://tracker.webtorrent.dev',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.btorrent.xyz',
  'wss://tracker.files.fm:7073/announce',
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.openbittorrent.com:80/announce',
  'udp://explodie.org:6969/announce'
]

export interface BulletinConfig {
  domains: string[]
  intervalMinutes: number
  codeLength: number
  salt: string
}

function hash32(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** 与公报页内联脚本同一算法：FNV-1a + xorshift32 → a-z0-9 码 */
export function seededCode(seedText: string, length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let state = hash32(seedText) || 1
  let output = ''
  for (let i = 0; i < length; i += 1) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    output += alphabet[state % alphabet.length]
  }
  return output
}

export function slotFor(intervalMinutes: number, now = Date.now()): number {
  return Math.floor(now / (Math.max(1, intervalMinutes) * 60000))
}

export function parseBulletinConfig(html: string): BulletinConfig | null {
  const configMatch = html.match(/CONFIG\s*=\s*\{([\s\S]*?)\}\s*;/)
  if (!configMatch) return null
  const body = configMatch[1]
  const domainsRaw = body.match(/domains\s*:\s*\[([\s\S]*?)\]/)?.[1] ?? ''
  const domains = [...domainsRaw.matchAll(/["']([^"']+)["']/g)].map((m) => m[1].trim()).filter(Boolean)
  if (!domains.length) return null
  return {
    domains,
    intervalMinutes: Number(body.match(/intervalMinutes\s*:\s*(\d+)/)?.[1]) || 30,
    codeLength: Number(body.match(/codeLength\s*:\s*(\d+)/)?.[1]) || 8,
    salt: body.match(/salt\s*:\s*["']([^"']*)["']/)?.[1] ?? 'address-page-2026'
  }
}

/** 用公报页配置算出当前与上一时段的候选入口 */
export function buildCandidates(config: BulletinConfig, now = Date.now()): MagnetCandidate[] {
  const slot = slotFor(config.intervalMinutes, now)
  const candidates: MagnetCandidate[] = []
  for (const source of ['current', 'previous'] as const) {
    const targetSlot = source === 'current' ? slot : slot - 1
    config.domains.forEach((domain, index) => {
      const clean = domain.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase()
      const code = seededCode(`${config.salt}|${clean}|${targetSlot}|${index}`, config.codeLength)
      candidates.push({ url: `https://${code}.${clean}`, host: `${code}.${clean}`, code, domain: clean, source })
    })
  }
  return candidates
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/[\s\u3000]+/g, ' ').trim()
}

function parseMeta(chunk: string, label: string): string {
  const match = chunk.match(new RegExp(`${label}[：:]\\s*([^<\\n]+)`))
  return match ? match[1].trim() : ''
}

/** 去掉标题前的分类徽标（<span class="zsky-result-category">…嵌套 span…</span></span>） */
function stripCategory(inner: string): string {
  const idx = inner.indexOf('zsky-result-category')
  if (idx < 0) return inner
  const tail = inner.slice(idx)
  const end = tail.match(/<\/span>\s*<\/span>/)
  if (!end || end.index === undefined) return inner
  return tail.slice(end.index + end[0].length)
}

/** 识别站点正常的“无搜索结果”页面，避免把 0 条结果误判为页面结构失效。 */
export function isNoResultSearchPage(html: string): boolean {
  const text = html.replace(/&nbsp;/gi, ' ')
  return /共\s*0\s*条/.test(text) || /没有找到匹配资源/.test(text)
}

/** 解析搜索结果页（一个页面 20 条） */
export function parseSearchPage(html: string): { items: MagnetItem[]; total: number } {
  const totalRaw = html.match(/共\s*([\d,]+)\s*条/)?.[1] ?? '0'
  const total = Number(totalRaw.replace(/,/g, '')) || 0
  const items: MagnetItem[] = []
  const parts = html.split('<article class="resource resource-card"')
  for (const part of parts.slice(1)) {
    const end = part.indexOf('</article>')
    const chunk = part.slice(0, end >= 0 ? end : 4000)
    const hash = chunk.match(/\/hash\/([a-f0-9]{40})\.html/i)?.[1]
    if (!hash) continue
    const titleRaw = chunk.match(/<h2>\s*<a[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? ''
    items.push({
      hash,
      title: stripTags(stripCategory(titleRaw)) || hash,
      category: decodeEntities(chunk.match(/data-tp-kind="([^"]*)"/)?.[1] ?? ''),
      size: parseMeta(chunk, '大小'),
      addedAt: parseMeta(chunk, '添加时间'),
      lastSeen: parseMeta(chunk, '最近下载'),
      detailPath: `/hash/${hash}.html`
    })
  }
  return { items, total }
}

/** 从详情页 HTML 里提取磁力链接 */
export function parseDetailMagnet(html: string): string {
  const href = html.match(/href="(magnet:\?[^"]+)"/i)?.[1]
  if (href) return decodeEntities(href)
  const text = html.match(/(magnet:\?xt=urn:btih:[a-zA-Z0-9]+[^\s"'<]*)/)?.[1]
  return text ? decodeEntities(text) : ''
}

export function buildMagnet(hash: string, title: string, extraTrackers: string[] = []): string {
  const params = [`xt=urn:btih:${hash}`]
  if (title) params.push(`dn=${encodeURIComponent(title)}`)
  for (const tracker of [...DEFAULT_TRACKERS, ...extraTrackers]) {
    if (tracker.trim()) params.push(`tr=${encodeURIComponent(tracker.trim())}`)
  }
  return `magnet:?${params.join('&')}`
}
