import type { SignParams, SignResult, SignStatus } from '../../shared/types'
import type { ConfigStore } from '../config'
import { QuarkClient } from './quark'
import { detectSignCookieKind, hasCompleteSignParams, resolveSignParams } from './signParams'

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function todayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

const MESSAGE_PC_COOKIE =
  '当前 CK 是 PC 网页端 Cookie，不含移动端签到参数（kps / sign / vcode）。夸克签到接口只认这三个参数，参考项目也是从 CK 中提取它们、缺失就跳过签到。请粘贴能签到的那份完整 CK，或在下方手动填写三个参数。'

const MESSAGE_NO_PARAMS =
  '未找到签到参数：CK 中没有 kps / sign / vcode。请粘贴含这三个参数的完整 CK，或在下方手动填写。'

export class CheckinService {
  private readonly config: ConfigStore
  onResult?: (result: SignResult) => void

  constructor(config: ConfigStore) {
    this.config = config
  }

  private resolveCredentials(): SignParams {
    const runtime = this.config.get()
    return resolveSignParams(runtime.checkin, runtime.account.cookie)
  }

  status(): SignStatus {
    const checkin = this.config.get().checkin
    const runtime = this.config.get()
    const credentials = this.resolveCredentials()
    const configured = hasCompleteSignParams(credentials)
    return {
      configured,
      cookieKind: detectSignCookieKind(credentials, runtime.account.cookie),
      auto: checkin.auto,
      time: checkin.time,
      lastDate: checkin.lastDate,
      lastResult: checkin.lastResult,
      todaySigned: checkin.lastDate === todayKey()
    }
  }

  async signNow(params?: SignParams): Promise<SignResult> {
    const runtime = this.config.get()
    if (params && params.kps.trim() && params.sign.trim() && params.vcode.trim()) {
      this.config.patch({ checkin: params })
    }
    const credentials = this.resolveCredentials()

    if (!hasCompleteSignParams(credentials)) {
      const kind = detectSignCookieKind(credentials, runtime.account.cookie)
      const result: SignResult = {
        success: false,
        message: kind === 'pc' ? MESSAGE_PC_COOKIE : runtime.account.cookie ? MESSAGE_NO_PARAMS : '请先配置夸克 CK'
      }
      this.onResult?.(result)
      return result
    }

    const client = new QuarkClient(runtime.account.cookie)
    let info: Record<string, unknown>
    try {
      info = await client.growthInfo(credentials)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const result: SignResult = {
        success: false,
        message: `签到信息读取失败：${message}`
      }
      this.onResult?.(result)
      return result
    }

    if (!info || Object.keys(info).length === 0) {
      const result: SignResult = {
        success: false,
        message: '签到参数无效或已过期（签到接口返回空数据），请重新获取 kps / sign / vcode'
      }
      this.onResult?.(result)
      return result
    }

    const capSign = (info.cap_sign ?? {}) as Record<string, unknown>
    const capComposition = (info.cap_composition ?? {}) as Record<string, unknown>
    let totalCapacity = Number(info.total_capacity ?? 0)
    let signRewardTotal = Number(capComposition.sign_reward ?? 0)
    const progress = `${Number(capSign.sign_progress ?? 0)}/${Number(capSign.sign_target ?? 0)}`

    if (capSign.sign_daily) {
      const reward = Number(capSign.sign_daily_reward ?? 0)
      const message = `今日已签到 +${formatBytes(reward)}，连签进度 ${progress}`
      this.config.setCheckinResult(todayKey(), message)
      const result: SignResult = {
        success: true,
        alreadySigned: true,
        rewardBytes: reward,
        message,
        progress,
        totalCapacity,
        signRewardTotal
      }
      this.onResult?.(result)
      return result
    }

    try {
      const signData = await client.growthSign(credentials)
      // 与参考项目保持一致：只要接口返回了 data 就视为签到成功，奖励可能为 0
      if (!signData || Object.keys(signData).length === 0) {
        const result: SignResult = {
          success: false,
          message: '签到接口未返回数据：参数可能已过期，请重新获取 kps / sign / vcode'
        }
        this.onResult?.(result)
        return result
      }
      const reward = Number(signData.sign_daily_reward ?? 0)
      // 签到后重新读取一次，拿到最新的总容量与签到累计奖励
      try {
        const refreshed = await client.growthInfo(credentials)
        const refreshedComposition = (refreshed.cap_composition ?? {}) as Record<string, unknown>
        if (refreshed.total_capacity) totalCapacity = Number(refreshed.total_capacity)
        if (refreshedComposition.sign_reward) signRewardTotal = Number(refreshedComposition.sign_reward)
      } catch {
        // 读取失败不影响签到结果
      }
      const message = `签到成功 +${formatBytes(reward)}，连签进度 ${progress}`
      this.config.setCheckinResult(todayKey(), message)
      const result: SignResult = {
        success: true,
        rewardBytes: reward,
        message,
        progress,
        totalCapacity,
        signRewardTotal
      }
      this.onResult?.(result)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const result: SignResult = { success: false, message: `签到失败：${message}` }
      this.onResult?.(result)
      return result
    }
  }

  shouldAutoSign(): boolean {
    const checkin = this.config.get().checkin
    if (!checkin.auto) return false
    if (!hasCompleteSignParams(this.resolveCredentials())) return false
    return checkin.lastDate !== todayKey()
  }

  dueByTime(): boolean {
    const checkin = this.config.get().checkin
    const [hourText, minuteText] = checkin.time.split(':')
    const hour = Number(hourText)
    const minute = Number(minuteText)
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return true
    const now = new Date()
    return now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute
  }
}
