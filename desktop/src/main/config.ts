import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AppConfig,
  ConfigPatch,
  DownloadConfig,
  PanHubConfig,
  PublicConfig,
  RuntimeConfig,
  ThemeMode
} from '../shared/types'
import { hasCompleteSignParams, resolveSignParams } from './services/signParams'

const ENC_PREFIX = 'enc:'
const PLAIN_PREFIX = 'plain:'

interface StoredConfig {
  version: 1
  account: {
    cookie: string
    nickname: string
    memberType?: string
    totalCapacity?: number
    useCapacity?: number
  }
  checkin: {
    kps: string
    sign: string
    vcode: string
    auto: boolean
    time: string
    lastDate: string
    lastResult: string
  }
  download: DownloadConfig
  panhub: PanHubConfig
  app: AppConfig
}

function encrypt(value: string): string {
  if (!value) return ''
  if (safeStorage.isEncryptionAvailable()) {
    return ENC_PREFIX + safeStorage.encryptString(value).toString('base64')
  }
  return PLAIN_PREFIX + Buffer.from(value, 'utf8').toString('base64')
}

function decrypt(value: string): string {
  if (!value) return ''
  if (value.startsWith(ENC_PREFIX)) {
    try {
      return safeStorage.decryptString(Buffer.from(value.slice(ENC_PREFIX.length), 'base64'))
    } catch {
      return ''
    }
  }
  if (value.startsWith(PLAIN_PREFIX)) {
    return Buffer.from(value.slice(PLAIN_PREFIX.length), 'base64').toString('utf8')
  }
  return value
}

function defaultConfig(): RuntimeConfig {
  return {
    account: {
      cookie: '',
      nickname: '',
      memberType: '',
      totalCapacity: 0,
      useCapacity: 0
    },
    checkin: {
      kps: '',
      sign: '',
      vcode: '',
      auto: true,
      time: '08:05',
      lastDate: '',
      lastResult: ''
    },
    download: {
      root: path.join(app.getPath('downloads'), 'QuarkPilot'),
      fileConcurrency: 2,
      connections: 32,
      deleteMode: 'recycle',
      shutdownOnComplete: false,
      shutdownDelay: 60,
      powerAction: 'shutdown'
    },
    panhub: {
      base: 'https://panhub.shenzjd.com',
      ticket: '',
      ticketExp: 0
    },
    app: {
      autoLaunch: false,
      minimizeToTray: true,
      theme: 'system'
    }
  }
}

function validTheme(value: unknown): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system'
}

export class ConfigStore {
  private readonly file: string
  private runtime: RuntimeConfig = defaultConfig()

  constructor() {
    this.file = path.join(app.getPath('userData'), 'config.json')
    this.load()
  }

  private load(): void {
    const defaults = defaultConfig()
    let stored: StoredConfig | null = null
    try {
      if (fs.existsSync(this.file)) {
        stored = JSON.parse(fs.readFileSync(this.file, 'utf8')) as StoredConfig
      }
    } catch {
      stored = null
    }
    if (!stored) {
      this.runtime = defaults
      this.save()
      return
    }

    this.runtime = {
      account: {
        cookie: decrypt(stored.account?.cookie ?? ''),
        nickname: stored.account?.nickname ?? '',
        memberType: stored.account?.memberType ?? '',
        totalCapacity: Number(stored.account?.totalCapacity) || 0,
        useCapacity: Number(stored.account?.useCapacity) || 0
      },
      checkin: {
        kps: decrypt(stored.checkin?.kps ?? ''),
        sign: decrypt(stored.checkin?.sign ?? ''),
        vcode: decrypt(stored.checkin?.vcode ?? ''),
        auto: stored.checkin?.auto ?? defaults.checkin.auto,
        time: stored.checkin?.time || defaults.checkin.time,
        lastDate: stored.checkin?.lastDate ?? '',
        lastResult: stored.checkin?.lastResult ?? ''
      },
      download: {
        root: stored.download?.root || defaults.download.root,
        fileConcurrency: Math.min(4, Math.max(1, Number(stored.download?.fileConcurrency) || 2)),
        connections: Math.max(1, Number(stored.download?.connections) || 32),
        deleteMode: stored.download?.deleteMode === 'permanent' ? 'permanent' : 'recycle',
        shutdownOnComplete: Boolean(stored.download?.shutdownOnComplete),
        shutdownDelay: Math.min(3600, Math.max(0, Math.round(Number(stored.download?.shutdownDelay ?? 60)))),
        powerAction:
          stored.download?.powerAction === 'sleep' || stored.download?.powerAction === 'hibernate'
            ? stored.download.powerAction
            : 'shutdown'
      },
      panhub: {
        base: stored.panhub?.base || defaults.panhub.base,
        ticket: stored.panhub?.ticket ?? '',
        ticketExp: Number(stored.panhub?.ticketExp) || 0
      },
      app: {
        autoLaunch: Boolean(stored.app?.autoLaunch),
        minimizeToTray: stored.app?.minimizeToTray ?? true,
        theme: validTheme(stored.app?.theme)
      }
    }
  }

  save(): void {
    const stored: StoredConfig = {
      version: 1,
      account: {
        cookie: encrypt(this.runtime.account.cookie),
        nickname: this.runtime.account.nickname,
        memberType: this.runtime.account.memberType,
        totalCapacity: this.runtime.account.totalCapacity,
        useCapacity: this.runtime.account.useCapacity
      },
      checkin: {
        kps: encrypt(this.runtime.checkin.kps),
        sign: encrypt(this.runtime.checkin.sign),
        vcode: encrypt(this.runtime.checkin.vcode),
        auto: this.runtime.checkin.auto,
        time: this.runtime.checkin.time,
        lastDate: this.runtime.checkin.lastDate,
        lastResult: this.runtime.checkin.lastResult
      },
      download: this.runtime.download,
      panhub: this.runtime.panhub,
      app: this.runtime.app
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(stored, null, 2), 'utf8')
  }

  get(): RuntimeConfig {
    return this.runtime
  }

  publicConfig(): PublicConfig {
    const c = this.runtime
    return {
      account: {
        nickname: c.account.nickname,
        cookieSet: Boolean(c.account.cookie),
        memberType: c.account.memberType,
        totalCapacity: c.account.totalCapacity,
        useCapacity: c.account.useCapacity
      },
      checkin: {
        configured: hasCompleteSignParams(resolveSignParams(c.checkin, c.account.cookie)),
        auto: c.checkin.auto,
        time: c.checkin.time,
        lastDate: c.checkin.lastDate,
        lastResult: c.checkin.lastResult
      },
      download: { ...c.download },
      panhub: { base: c.panhub.base, ticketExp: c.panhub.ticketExp },
      app: { ...c.app }
    }
  }

  patch(patch: ConfigPatch): PublicConfig {
    if (patch.account && typeof patch.account.cookie === 'string' && patch.account.cookie.trim()) {
      this.runtime.account.cookie = patch.account.cookie.trim()
    }

    if (patch.checkin) {
      const p = patch.checkin
      if (p.clear) {
        this.runtime.checkin.kps = ''
        this.runtime.checkin.sign = ''
        this.runtime.checkin.vcode = ''
      } else {
        if (typeof p.kps === 'string' && p.kps.trim()) this.runtime.checkin.kps = p.kps.trim()
        if (typeof p.sign === 'string' && p.sign.trim()) this.runtime.checkin.sign = p.sign.trim()
        if (typeof p.vcode === 'string' && p.vcode.trim()) {
          this.runtime.checkin.vcode = p.vcode.trim()
        }
      }
      if (typeof p.auto === 'boolean') this.runtime.checkin.auto = p.auto
      if (typeof p.time === 'string' && /^\d{1,2}:\d{2}$/.test(p.time)) {
        this.runtime.checkin.time = p.time
      }
    }

    if (patch.download) {
      const d = patch.download
      if (typeof d.root === 'string' && d.root.trim()) this.runtime.download.root = d.root.trim()
      if (typeof d.fileConcurrency === 'number') {
        this.runtime.download.fileConcurrency = Math.min(4, Math.max(1, d.fileConcurrency))
      }
      if (typeof d.connections === 'number') {
        this.runtime.download.connections = Math.max(1, d.connections)
      }
      if (d.deleteMode === 'recycle' || d.deleteMode === 'permanent') {
        this.runtime.download.deleteMode = d.deleteMode
      }
      if (typeof d.shutdownOnComplete === 'boolean') {
        this.runtime.download.shutdownOnComplete = d.shutdownOnComplete
      }
      if (typeof d.shutdownDelay === 'number' && Number.isFinite(d.shutdownDelay)) {
        this.runtime.download.shutdownDelay = Math.min(3600, Math.max(0, Math.round(d.shutdownDelay)))
      }
      if (d.powerAction === 'shutdown' || d.powerAction === 'sleep' || d.powerAction === 'hibernate') {
        this.runtime.download.powerAction = d.powerAction
      }
    }

    if (patch.panhub && typeof patch.panhub.base === 'string' && patch.panhub.base.trim()) {
      this.runtime.panhub.base = patch.panhub.base.trim().replace(/\/+$/, '')
    }

    if (patch.app) {
      const a = patch.app
      if (typeof a.autoLaunch === 'boolean') this.runtime.app.autoLaunch = a.autoLaunch
      if (typeof a.minimizeToTray === 'boolean') this.runtime.app.minimizeToTray = a.minimizeToTray
      if (a.theme) this.runtime.app.theme = validTheme(a.theme)
    }

    this.save()
    return this.publicConfig()
  }

  setAccountInfo(
    nickname: string,
    memberType: string,
    totalCapacity: number,
    useCapacity: number
  ): void {
    this.runtime.account.nickname = nickname
    this.runtime.account.memberType = memberType
    this.runtime.account.totalCapacity = totalCapacity
    this.runtime.account.useCapacity = useCapacity
    this.save()
  }

  setNickname(nickname: string): void {
    this.setAccountInfo(
      nickname,
      this.runtime.account.memberType,
      this.runtime.account.totalCapacity,
      this.runtime.account.useCapacity
    )
  }

  setCheckinResult(lastDate: string, lastResult: string): void {
    this.runtime.checkin.lastDate = lastDate
    this.runtime.checkin.lastResult = lastResult
    this.save()
  }

  setTicket(ticket: string, ticketExp: number): void {
    this.runtime.panhub.ticket = ticket
    this.runtime.panhub.ticketExp = ticketExp
    this.save()
  }
}
