import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { LogLine } from '../shared/types'

const SECRET_KEYS = [
  'cookie',
  '__pus',
  '__puus',
  '__kps',
  '__ktd',
  '__kp',
  'ctoken',
  'kps',
  'sign',
  'vcode',
  'stoken',
  'ticket',
  'at',
  'token'
]

function redact(input: string): string {
  let text = input
  for (const key of SECRET_KEYS) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(new RegExp(`(${escaped}\\s*[=:]\\s*)([^;&\\s"']+)`, 'gi'), '$1***')
  }
  text = text.replace(/(download_url\s*[=:]\s*)([^"'\s]+)/gi, '$1***')
  return text
}

class Logger {
  private readonly lines: LogLine[] = []
  private readonly listeners = new Set<(line: LogLine) => void>()
  private dir = ''

  init(): void {
    this.dir = path.join(app.getPath('userData'), 'logs')
    fs.mkdirSync(this.dir, { recursive: true })
  }

  private writeFile(line: LogLine): void {
    try {
      if (!this.dir) this.init()
      const day = line.time.slice(0, 10)
      const file = path.join(this.dir, `quarkpilot-${day}.log`)
      fs.appendFile(file, `${line.time} [${line.level.toUpperCase()}] [${line.scope}] ${line.message}\n`, () => {})
    } catch {
      // 日志写入失败不影响主流程
    }
  }

  log(level: LogLine['level'], scope: string, message: string): void {
    const line: LogLine = {
      id: randomUUID(),
      time: new Date().toISOString(),
      level,
      scope,
      message: redact(message)
    }
    this.lines.push(line)
    if (this.lines.length > 1000) this.lines.splice(0, this.lines.length - 1000)
    for (const listener of this.listeners) listener(line)
    this.writeFile(line)
    const prefix = level === 'error' ? '✖' : level === 'warn' ? '!' : '·'
    console.log(`${prefix} [${scope}] ${line.message}`)
  }

  info(scope: string, message: string): void {
    this.log('info', scope, message)
  }

  warn(scope: string, message: string): void {
    this.log('warn', scope, message)
  }

  error(scope: string, message: string): void {
    this.log('error', scope, message)
  }

  debug(scope: string, message: string): void {
    this.log('debug', scope, message)
  }

  list(): LogLine[] {
    return [...this.lines]
  }

  clear(): void {
    this.lines.length = 0
  }

  subscribe(listener: (line: LogLine) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getDir(): string {
    return this.dir
  }
}

export const logger = new Logger()
