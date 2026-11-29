import QRCode from 'qrcode'
import { randomUUID } from 'node:crypto'
import type { AccountInfo, QrLoginPollResult, QrLoginSession } from '../../shared/types'

export interface QrLoginPollInternal extends QrLoginPollResult {
  cookie?: string
}
import { logger } from '../logger'
import { QuarkClient } from './quark'

const CLIENT_ID = '532'
const CAS_BASE = 'https://uop.quark.cn/cas/ajax'
const QR_BASE = 'https://su.quark.cn/4_eMHBJ'
const ACCOUNT_INFO = 'https://pan.quark.cn/account/info'
const REFERER = 'https://pan.quark.cn/'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36'
const QR_TTL_MS = 300_000

interface LoginSession {
  requestId: string
  token: string
  cookies: Map<string, string>
  expiresAt: number
  exchanging: boolean
}

interface CasResponse {
  status?: number
  message?: string
  data?: {
    members?: {
      token?: string
      service_ticket?: string
    }
  }
}

function requestHeaders(cookies: Map<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'user-agent': UA,
    accept: 'application/json, text/plain, */*',
    'accept-language': 'zh-CN,zh;q=0.9',
    referer: REFERER,
    origin: 'https://pan.quark.cn'
  }
  if (cookies.size) headers.cookie = [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  return headers
}

function cookiePair(raw: string): [string, string] | null {
  const first = raw.split(';')[0] || ''
  const index = first.indexOf('=')
  if (index <= 0) return null
  const name = first.slice(0, index).trim()
  const value = first.slice(index + 1).trim()
  if (!name || !value) return null
  return [name, value]
}

function absorbCookies(headers: Headers, jar: Map<string, string>): void {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
  const values = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : []
  if (!values.length) {
    const single = headers.get('set-cookie')
    if (single) values.push(single)
  }
  for (const raw of values) {
    const pair = cookiePair(raw)
    if (pair) jar.set(pair[0], pair[1])
  }
}

function isAllowedQuarkHost(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase()
    return host === 'quark.cn' || host.endsWith('.quark.cn')
  } catch {
    return false
  }
}

class QuarkQrLoginService {
  private readonly sessions = new Map<string, LoginSession>()

  async start(): Promise<QrLoginSession> {
    const requestId = randomUUID()
    const cookies = new Map<string, string>()
    const url = `${CAS_BASE}/getTokenForQrcodeLogin?client_id=${CLIENT_ID}&v=1.2&request_id=${encodeURIComponent(requestId)}&uc_param_str=`
    let response: Response
    try {
      response = await fetch(url, { headers: requestHeaders(cookies), signal: AbortSignal.timeout(25_000) })
    } catch (error) {
      throw new Error(`获取夸克二维码失败：${error instanceof Error ? error.message : String(error)}`)
    }
    absorbCookies(response.headers, cookies)
    const json = (await response.json()) as CasResponse
    const token = json.data?.members?.token
    if (json.status !== 2000000 || !token) {
      throw new Error(json.message || '获取夸克二维码失败，请稍后重试')
    }

    const qrContent = `${QR_BASE}?token=${encodeURIComponent(token)}&client_id=${CLIENT_ID}&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`
    const imageDataUrl = await QRCode.toDataURL(qrContent, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 320,
      color: { dark: '#0b1220', light: '#ffffff' }
    })
    const sessionId = randomUUID()
    const expiresAt = Date.now() + QR_TTL_MS
    this.sessions.set(sessionId, { requestId, token, cookies, expiresAt, exchanging: false })
    logger.info('账号', '已生成夸克扫码登录二维码')
    return { sessionId, imageDataUrl, expiresAt }
  }

  async poll(sessionId: string): Promise<QrLoginPollInternal> {
    const session = this.sessions.get(sessionId)
    if (!session) return { status: 'expired', message: '二维码会话已结束，请重新获取' }
    if (Date.now() >= session.expiresAt) {
      this.sessions.delete(sessionId)
      return { status: 'expired', message: '二维码已过期，请重新获取' }
    }
    if (session.exchanging) return { status: 'waiting' }

    const url = `${CAS_BASE}/getServiceTicketByQrcodeToken?client_id=${CLIENT_ID}&v=1.2&request_id=${encodeURIComponent(session.requestId)}&token=${encodeURIComponent(session.token)}&uc_param_str=`
    let response: Response
    try {
      response = await fetch(url, {
        headers: requestHeaders(session.cookies),
        signal: AbortSignal.timeout(15_000)
      })
    } catch {
      return { status: 'waiting' }
    }
    absorbCookies(response.headers, session.cookies)
    let json: CasResponse
    try {
      json = (await response.json()) as CasResponse
    } catch {
      return { status: 'waiting' }
    }

    if ([50004002, 50004003, 50004004].includes(json.status ?? 0)) {
      this.sessions.delete(sessionId)
      return { status: 'expired', message: '二维码已过期，请重新获取' }
    }
    if (json.status !== 2000000) return { status: 'waiting' }
    const ticket = json.data?.members?.service_ticket
    if (!ticket) return { status: 'waiting' }

    session.exchanging = true
    try {
      const result = await this.exchangeTicket(ticket, session.cookies)
      this.sessions.delete(sessionId)
      return { status: 'confirmed', account: result.account, cookie: result.cookie }
    } catch (error) {
      this.sessions.delete(sessionId)
      logger.warn('账号', `扫码登录回调失败：${error instanceof Error ? error.message : String(error)}`)
      return { status: 'error', message: error instanceof Error ? error.message : String(error) }
    }
  }

  cancel(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  private async exchangeTicket(serviceTicket: string, jar: Map<string, string>): Promise<{ account: AccountInfo; cookie: string }> {
    let nextUrl: string | null = `${ACCOUNT_INFO}?st=${encodeURIComponent(serviceTicket)}&fr=pc&platform=pc`
    for (let hop = 0; hop < 8 && nextUrl; hop += 1) {
      if (!isAllowedQuarkHost(nextUrl)) throw new Error('登录回调跳转到了非夸克域名，已拒绝继续')
      const response: Response = await fetch(nextUrl, {
        headers: requestHeaders(jar),
        redirect: 'manual',
        signal: AbortSignal.timeout(25_000)
      })
      absorbCookies(response.headers, jar)
      const location: string | null = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel()
        nextUrl = new URL(location, nextUrl).toString()
      } else {
        await response.body?.cancel()
        nextUrl = null
      }
    }

    const cookie = [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
    if (!jar.has('__pus')) throw new Error('登录成功但未获取到夸克登录 Cookie，请重试')
    const client = new QuarkClient(cookie)
    const info = await client.accountInfo()
    const member = await client.memberInfo().catch(() => null)
    return {
      account: {
        ...info,
        ...(member ?? {})
      },
      // 保存接口响应合并后的最终 Cookie（其中通常包含 __puus）。
      cookie: client.cookie
    }
  }
}

export const quarkQrLogin = new QuarkQrLoginService()