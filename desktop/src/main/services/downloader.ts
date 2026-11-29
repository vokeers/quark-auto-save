import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

export interface DownloadFileOptions {
  url: string
  size: number
  destPath: string
  headers: Record<string, string>
  connections: number
  signal: AbortSignal
  onProgress: (downloaded: number, total: number, speed: number) => void
  refreshUrl: () => Promise<string>
}

interface Chunk {
  start: number
  end: number
  done: boolean
  /** 块内已写入字节数，用于恢复未完成块的进度 */
  offset?: number
}

interface Meta {
  size: number
  chunks: Chunk[]
}

class RangeUnsupportedError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file)
    return true
  } catch {
    return false
  }
}

async function statSize(file: string): Promise<number> {
  try {
    return (await fsp.stat(file)).size
  } catch {
    return -1
  }
}

function parseTotalFromContentRange(value: string | null): number {
  if (!value) return 0
  const match = value.match(/\/(\d+)$/)
  return match ? Number(match[1]) : 0
}

async function probeRange(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  refreshUrl: () => Promise<string>
): Promise<{ rangeOk: boolean; total: number; url: string }> {
  let currentUrl = url
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fetch(currentUrl, {
      headers: { ...headers, range: 'bytes=0-0', 'accept-encoding': 'identity' },
      signal
    })
    if (res.status === 401 || res.status === 403 || res.status === 410) {
      await res.body?.cancel()
      currentUrl = await refreshUrl()
      continue
    }
    if (res.status === 206) {
      const total = parseTotalFromContentRange(res.headers.get('content-range'))
      await res.body?.cancel()
      return { rangeOk: true, total, url: currentUrl }
    }
    if (res.status === 200) {
      const total = Number(res.headers.get('content-length')) || 0
      await res.body?.cancel()
      return { rangeOk: false, total, url: currentUrl }
    }
    await res.body?.cancel()
    throw new Error(`探测下载链接失败（HTTP ${res.status}）`)
  }
  throw new Error('下载链接已失效，请重试')
}

async function writeAll(handle: fsp.FileHandle, data: Uint8Array, position: number): Promise<void> {
  let offset = 0
  while (offset < data.length) {
    const { bytesWritten } = await handle.write(data, offset, data.length - offset, position + offset)
    if (bytesWritten <= 0) throw new Error('写入本地文件失败')
    offset += bytesWritten
  }
}

const MIN_CHUNK_SIZE = 8 * 1024 * 1024
const MAX_CHUNKS = 2048

function chunkSizeFor(size: number): number {
  return Math.max(MIN_CHUNK_SIZE, Math.ceil(size / MAX_CHUNKS))
}

function buildChunks(size: number): Chunk[] {
  // 固定 8MB 分块（超大文件自动放大），保证断点续传粒度足够细
  const chunkSize = chunkSizeFor(size)
  const chunks: Chunk[] = []
  let start = 0
  while (start < size) {
    const end = Math.min(size - 1, start + chunkSize - 1)
    chunks.push({ start, end, done: false, offset: 0 })
    start = end + 1
  }
  return chunks
}

async function finalize(partPath: string, destPath: string): Promise<void> {
  const finalSize = await statSize(partPath)
  const expected = await statSize(destPath)
  if (expected === finalSize && expected >= 0) {
    await fsp.rm(partPath, { force: true })
    return
  }
  await fsp.mkdir(path.dirname(destPath), { recursive: true })
  await fsp.rm(destPath, { force: true })
  await fsp.rename(partPath, destPath)
}

async function downloadSingle(options: DownloadFileOptions, url: string, total: number): Promise<void> {
  const partPath = `${options.destPath}.part`
  await fsp.mkdir(path.dirname(options.destPath), { recursive: true })

  let currentUrl = url
  const totalBytes = total || options.size || 0

  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (options.signal.aborted) throw new Error('下载已取消')
    // 每次重试都从头写，计数也必须归零，否则进度和最终大小校验都会错
    let downloaded = 0
    let lastTime = Date.now()
    let lastBytes = 0
    let speed = 0
    try {
      await fsp.rm(partPath, { force: true })
      const res = await fetch(currentUrl, {
        headers: { ...options.headers, 'accept-encoding': 'identity' },
        signal: options.signal
      })
      if (res.status === 401 || res.status === 403 || res.status === 410) {
        await res.body?.cancel()
        currentUrl = await options.refreshUrl()
        continue
      }
      if (!res.ok || !res.body) throw new Error(`下载失败（HTTP ${res.status}）`)

      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          downloaded += chunk.length
          const now = Date.now()
          if (now - lastTime >= 500) {
            speed = ((downloaded - lastBytes) * 1000) / Math.max(1, now - lastTime)
            lastTime = now
            lastBytes = downloaded
            options.onProgress(downloaded, totalBytes, speed)
          }
          if (options.signal.aborted) {
            callback(new Error('下载已取消'))
            return
          }
          callback(null, chunk)
        }
      })

      // pipeline 负责背压、错误传播和文件句柄释放，避免流错误导致句柄泄漏
      await pipeline(
        Readable.fromWeb(res.body as unknown as NodeReadableStream<Uint8Array>),
        counter,
        fs.createWriteStream(partPath, { flags: 'w' }),
        { signal: options.signal }
      )
      options.onProgress(downloaded, totalBytes || downloaded, 0)
      if (totalBytes && downloaded !== totalBytes) {
        throw new Error(`下载大小不匹配：期望 ${totalBytes}，实际 ${downloaded}`)
      }
      await finalize(partPath, options.destPath)
      return
    } catch (error) {
      if (options.signal.aborted) throw error
      if (attempt === 4) throw error
      await sleep(1500 * (attempt + 1))
      currentUrl = await options.refreshUrl().catch(() => currentUrl)
    }
  }
}

export async function downloadFile(options: DownloadFileOptions): Promise<void> {
  const destSize = await statSize(options.destPath)
  if (options.size > 0 && destSize === options.size) {
    options.onProgress(options.size, options.size, 0)
    return
  }

  await fsp.mkdir(path.dirname(options.destPath), { recursive: true })
  const partPath = `${options.destPath}.part`
  const metaPath = `${options.destPath}.qdl.json`

  const probe = await probeRange(options.url, options.headers, options.signal, options.refreshUrl)
  const total = options.size > 0 ? options.size : probe.total
  if (!probe.rangeOk || !total) {
    await downloadSingle(options, probe.url, total)
    return
  }

  let meta: Meta | null = null
  try {
    if (await exists(metaPath)) {
      const parsed = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as Meta
      const firstSize = parsed?.chunks?.[0] ? parsed.chunks[0].end - parsed.chunks[0].start + 1 : 0
      const expectedFirst = Math.min(chunkSizeFor(total), total)
      if (parsed?.size === total && Array.isArray(parsed.chunks) && parsed.chunks.length && firstSize === expectedFirst) {
        meta = parsed
      }
    }
  } catch {
    meta = null
  }

  const partSize = await statSize(partPath)
  if (!meta || partSize !== total) {
    meta = { size: total, chunks: buildChunks(total) }
    await fsp.writeFile(metaPath, JSON.stringify(meta), 'utf8')
    const handle = await fsp.open(partPath, 'w')
    await handle.truncate(total)
    await handle.close()
  }

  const currentMeta = meta
  const handle = await fsp.open(partPath, 'r+')
  let downloaded = currentMeta.chunks.reduce(
    (sum, chunk) =>
      sum + (chunk.done ? chunk.end - chunk.start + 1 : Math.min(chunk.offset ?? 0, chunk.end - chunk.start + 1)),
    0
  )
  let speed = 0
  let lastTime = Date.now()
  let lastBytes = downloaded
  let lastEmit = 0
  let currentUrl = probe.url

  const emit = (force = false): void => {
    const now = Date.now()
    if (!force && now - lastEmit < 400) return
    if (now - lastTime >= 500) {
      speed = ((downloaded - lastBytes) * 1000) / Math.max(1, now - lastTime)
      lastTime = now
      lastBytes = downloaded
    }
    lastEmit = now
    options.onProgress(downloaded, total, speed)
  }

  let metaClosed = false
  let metaSaveChain: Promise<void> = Promise.resolve()
  const saveMeta = (): Promise<void> => {
    if (metaClosed) return Promise.resolve()
    metaSaveChain = metaSaveChain.then(async () => {
      if (metaClosed) return
      try {
        await fsp.writeFile(metaPath, JSON.stringify(currentMeta), 'utf8')
      } catch {
        // 元数据保存失败时继续下载
      }
    })
    return metaSaveChain
  }
  let lastMetaSave = Date.now()
  options.onProgress(downloaded, total, 0)

  try {
    const pending = currentMeta.chunks.filter((chunk) => !chunk.done)

    const downloadChunk = async (chunk: Chunk): Promise<void> => {
      const expected = chunk.end - chunk.start + 1
      let offset = Math.min(Math.max(0, chunk.offset ?? 0), expected)
      if (offset >= expected) {
        chunk.done = true
        await saveMeta()
        return
      }
      for (let attempt = 0; attempt < 8; attempt += 1) {
        if (options.signal.aborted) throw new Error('下载已取消')
        try {
          const res = await fetch(currentUrl, {
            headers: {
              ...options.headers,
              range: `bytes=${chunk.start + offset}-${chunk.end}`,
              'accept-encoding': 'identity'
            },
            signal: options.signal
          })
          if (res.status === 401 || res.status === 403 || res.status === 410) {
            await res.body?.cancel()
            currentUrl = await options.refreshUrl()
            continue
          }
          if (res.status === 200) {
            await res.body?.cancel()
            throw new RangeUnsupportedError('服务器不支持分片下载')
          }
          if (res.status !== 206 || !res.body) {
            await res.body?.cancel()
            throw new Error(`分片下载失败（HTTP ${res.status}）`)
          }
          const reader = res.body.getReader()
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (chunk.start + offset + value.length > chunk.end + 1) {
              throw new Error('分片数据超出范围')
            }
            await writeAll(handle, value, chunk.start + offset)
            offset += value.length
            chunk.offset = offset
            downloaded += value.length
            emit()
            if (Date.now() - lastMetaSave >= 8000) {
              lastMetaSave = Date.now()
              void saveMeta()
            }
          }
          if (offset !== expected) throw new Error(`分片长度不完整：${offset}/${expected}`)
          chunk.done = true
          chunk.offset = expected
          await saveMeta()
          emit(true)
          return
        } catch (error) {
          if (options.signal.aborted) throw error
          if (error instanceof RangeUnsupportedError) throw error
          if (attempt === 7) throw error
          await sleep(1200 * (attempt + 1))
          currentUrl = await options.refreshUrl().catch(() => currentUrl)
        }
      }
    }

    let nextIndex = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const chunk = pending[nextIndex]
        nextIndex += 1
        if (!chunk) return
        await downloadChunk(chunk)
      }
    }

    const workerCount = Math.min(Math.max(1, options.connections), pending.length, 512)
    try {
      await Promise.all(Array.from({ length: workerCount }, () => worker()))
    } catch (error) {
      if (error instanceof RangeUnsupportedError) {
        metaClosed = true
        await metaSaveChain
        await handle.close()
        await fsp.rm(partPath, { force: true })
        await fsp.rm(metaPath, { force: true })
        await downloadSingle(options, currentUrl, total)
        return
      }
      throw error
    }

    await handle.sync()
    await handle.close()
    const finalSize = await statSize(partPath)
    if (finalSize !== total) throw new Error(`下载大小不匹配：期望 ${total}，实际 ${finalSize}`)
    const unfinished = currentMeta.chunks.filter((chunk) => !chunk.done)
    if (unfinished.length) throw new Error(`下载未完成：还有 ${unfinished.length} 个分片，请重试`)
    metaClosed = true
    await metaSaveChain
    await finalize(partPath, options.destPath)
    await fsp.rm(metaPath, { force: true })
    options.onProgress(total, total, 0)
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
}
