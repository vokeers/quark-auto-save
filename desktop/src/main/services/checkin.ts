import type { SignParams, SignResult, SignStatus } from '../../shared/types'
import type { ConfigStore } from '../config'
import { QuarkClient } from './quark'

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

export class CheckinService {
  private readonly config: ConfigStore
  onResult?: (result: SignResult) => void

  constructor(config: ConfigStore) {
    this.config = config
  }

  status(): SignStatus {
    const checkin = this.config.get().checkin
    return {
      configured: Boolean(checkin.kps && checkin.sign && checkin.vcode),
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
    const checkin = this.config.get().checkin
    const credentials = {
      kps: checkin.kps,
      sign: checkin.sign,
      vcode: checkin.vcode
    }

    if (!credentials.kps || !credentials.sign || !credentials.vcode) {
      const result: SignResult = {
        success: false,
        message: '未配置手机端签到参数（kps / sign / vcode），无法签到'
      }
      this.onResult?.(result)
      return result
    }
    if (!runtime.account.cookie) {
      const result: SignResult = { success: false, message: '请先配置夸克 CK' }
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
        message: '签到参数无效、已过期，或该账号未开通成长计划'
      }
      this.onResult?.(result)
      return result
    }

    const capSign = (info.cap_sign ?? {}) as Record<string, unknown>
    const capComposition = (info.cap_composition ?? {}) as Record<string, unknown>
    const totalCapacity = Number(info.total_capacity ?? 0)
    const signRewardTotal = Number(capComposition.sign_reward ?? 0)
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
      const reward = Number(signData.sign_daily_reward ?? 0)
      if (!reward) {
        const result: SignResult = {
          success: false,
          message: '签到接口未返回奖励信息，请稍后重试或检查签到参数'
        }
        this.onResult?.(result)
        return result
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
    if (!checkin.kps || !checkin.sign || !checkin.vcode) return false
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
