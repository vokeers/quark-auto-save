import type { SignCookieKind, SignParams } from '../../shared/types'

/**
 * 与参考项目 quark-auto-save 的 `_match_mparam_form_cookie` 保持一致：
 * 从完整 CK 中提取移动端签到参数 kps / sign / vcode。
 * 前缀断言 `(?<!\w)` 用于排除 PC 端的 `__kps` / `__ktd` 等同名 Cookie。
 */
export function parseSignParamsFromCookie(cookie: string): SignParams {
  if (!cookie) return { kps: '', sign: '', vcode: '' }
  // 取值到 ; & 或空白为止，兼容含 - . 等字符的 vcode / sign
  const read = (name: string): string => {
    const match = new RegExp(`(?<!\\w)${name}=([^;&\\s]+)`).exec(cookie)
    if (!match) return ''
    const raw = match[1].replace(/%25/g, '%').replace(/^["']|["']$/g, '')
    return raw
  }
  return { kps: read('kps'), sign: read('sign'), vcode: read('vcode') }
}

/** 手动填写的参数优先，其次从 CK 中自动识别 */
export function resolveSignParams(stored: Partial<SignParams> | undefined, cookie: string): SignParams {
  const fromCookie = parseSignParamsFromCookie(cookie)
  return {
    kps: (stored?.kps || '').trim() || fromCookie.kps,
    sign: (stored?.sign || '').trim() || fromCookie.sign,
    vcode: (stored?.vcode || '').trim() || fromCookie.vcode
  }
}

export function hasCompleteSignParams(params: Partial<SignParams> | undefined): boolean {
  return Boolean(params?.kps && params.sign && params.vcode)
}

/** PC 网页端 CK 的典型字段，用于给出更准确的提示 */
const PC_COOKIE_MARKERS = /(?<!\w)__(?:kps|ktd|uid|puus|pus|kp)=/

export function detectSignCookieKind(params: SignParams, cookie: string): SignCookieKind {
  if (hasCompleteSignParams(params)) return 'ready'
  if (!cookie.trim()) return 'none'
  return PC_COOKIE_MARKERS.test(cookie) ? 'pc' : 'none'
}
