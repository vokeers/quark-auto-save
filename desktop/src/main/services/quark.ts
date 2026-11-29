const BASE_PC = 'https://drive-pc.quark.cn'
const BASE_M = 'https://drive-m.quark.cn'
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.14.2 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 Channel/pckk_other_ch'

export class QuarkError extends Error {
  status?: number
  code?: number

  constructor(message: string, options: { status?: number; code?: number } = {}) {
    super(message)
    this.name = 'QuarkError'
    this.status = options.status
    this.code = options.code
  }
}

export interface QuarkFileItem {
  fid: string
  file_name: string
  dir: boolean
  size: number
  updated_at?: number
  share_fid_token?: string
  include_items?: number
}

export interface QuarkDownloadItem {
  fid: string
  file_name: string
  download_url: string
  size?: number
}

export interface QuarkTaskResult {
  task_id?: string
  status?: number
  task_title?: string
  save_as?: { save_as_top_fids?: string[] }
  [key: string]: unknown
}

interface QuarkResponse<T> {
  status?: number
  code?: number
  message?: string
  data: T
  metadata?: { _total?: number; _count?: number; [key: string]: unknown }
}

interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>
  json?: unknown
  timeout?: number
  noCookie?: boolean
}

function buildUrl(url: string, query?: RequestOptions['query']): string {
  const u = new URL(url)
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') u.searchParams.set(key, String(value))
    }
  }
  return u.toString()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class QuarkClient {
  cookie: string

  constructor(cookie: string) {
    this.cookie = cookie.trim()
  }

  private headers(hasBody = false, noCookie = false): Record<string, string> {
    const headers: Record<string, string> = {
      'user-agent': UA,
      accept: 'application/json, text/plain, */*'
    }
    if (!noCookie) {
      headers.cookie = this.cookie
      headers.referer = 'https://pan.quark.cn/'
    }
    if (hasBody) headers['content-type'] = 'application/json'
    return headers
  }

  getDownloadHeaders(): Record<string, string> {
    return {
      cookie: this.cookie,
      'user-agent': UA,
      referer: 'https://pan.quark.cn/',
      accept: '*/*'
    }
  }

  private mergeSetCookies(res: Response): void {
    const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie
    const setCookies = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : []
    if (!setCookies.length) return
    const jar = new Map<string, string>()
    for (const part of this.cookie.split(';')) {
      const index = part.indexOf('=')
      if (index > 0) jar.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
    }
    for (const item of setCookies) {
      const first = item.split(';')[0]
      const index = first.indexOf('=')
      if (index > 0) jar.set(first.slice(0, index).trim(), first.slice(index + 1))
    }
    this.cookie = [...jar.entries()].map(([key, value]) => `${key}=${value}`).join('; ')
  }

  private async raw(method: string, url: string, options: RequestOptions = {}): Promise<{ json: QuarkResponse<unknown>; res: Response }> {
    let res: Response
    try {
      res = await fetch(buildUrl(url, options.query), {
        method,
        headers: this.headers(Boolean(options.json), Boolean(options.noCookie)),
        body: options.json === undefined ? undefined : JSON.stringify(options.json),
        signal: AbortSignal.timeout(options.timeout ?? 35000)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new QuarkError(`网络请求失败：${message}`)
    }
    this.mergeSetCookies(res)
    const text = await res.text()
    let json: QuarkResponse<unknown>
    try {
      json = JSON.parse(text) as QuarkResponse<unknown>
    } catch {
      throw new QuarkError(`夸克接口返回非 JSON（HTTP ${res.status}）`, { status: res.status })
    }
    return { json, res }
  }

  private async api<T>(method: string, url: string, options: RequestOptions = {}): Promise<QuarkResponse<T>> {
    const { json, res } = await this.raw(method, url, options)
    const status = typeof json.status === 'number' ? json.status : res.status
    const code = typeof json.code === 'number' ? json.code : undefined
    if (status !== 200 || (code !== undefined && code !== 0)) {
      throw new QuarkError(json.message || `夸克接口错误（status=${status}${code !== undefined ? `, code=${code}` : ''}）`, {
        status,
        code
      })
    }
    return json as QuarkResponse<T>
  }

  async accountInfo(): Promise<{ nickname: string; avatarUri?: string }> {
    const { json, res } = await this.raw('GET', 'https://pan.quark.cn/account/info', {
      query: { fr: 'pc', platform: 'pc' }
    })
    if (res.status !== 200) throw new QuarkError(`账号校验失败（HTTP ${res.status}）`, { status: res.status })
    const data = json.data as { nickname?: string; avatarUri?: string } | undefined
    if (!data?.nickname) throw new QuarkError('CK 无效或已过期，请重新获取')
    return { nickname: data.nickname, avatarUri: data.avatarUri }
  }

  async memberInfo(): Promise<{ memberType: string; totalCapacity: number; useCapacity: number }> {
    const response = await this.api<Record<string, unknown>>('GET', `${BASE_PC}/1/clouddrive/member`, {
      query: { pr: 'ucpro', fr: 'pc', uc_param_str: '' }
    })
    const data = response.data ?? {}
    return {
      memberType: String(data.member_type || 'NORMAL'),
      totalCapacity: Number(data.total_capacity) || 0,
      useCapacity: Number(data.use_capacity) || 0
    }
  }

  async growthInfo(params: { kps: string; sign: string; vcode: string }): Promise<Record<string, unknown>> {
    const response = await this.api<Record<string, unknown>>('GET', `${BASE_M}/1/clouddrive/capacity/growth/info`, {
      query: { pr: 'ucpro', fr: 'android', ...params },
      noCookie: true
    })
    return response.data ?? {}
  }

  async growthSign(params: { kps: string; sign: string; vcode: string }): Promise<Record<string, unknown>> {
    const response = await this.api<Record<string, unknown>>('POST', `${BASE_M}/1/clouddrive/capacity/growth/sign`, {
      query: { pr: 'ucpro', fr: 'android', ...params },
      json: { sign_cyclic: true },
      noCookie: true
    })
    return response.data ?? {}
  }

  async shareToken(pwdId: string, passcode = ''): Promise<{ stoken: string; title?: string; [key: string]: unknown }> {
    const response = await this.api<{ stoken: string; title?: string }>('POST', `${BASE_PC}/1/clouddrive/share/sharepage/token`, {
      query: { pr: 'ucpro', fr: 'pc' },
      json: { pwd_id: pwdId, passcode }
    })
    if (!response.data?.stoken) throw new QuarkError(response.message || '分享链接无效或需要提取码')
    return response.data
  }

  async shareDetail(pwdId: string, stoken: string, pdirFid = '0'): Promise<QuarkFileItem[]> {
    const merged: QuarkFileItem[] = []
    let page = 1
    for (;;) {
      const response = await this.api<{ list?: QuarkFileItem[] }>('GET', `${BASE_PC}/1/clouddrive/share/sharepage/detail`, {
        query: {
          pr: 'ucpro',
          fr: 'pc',
          pwd_id: pwdId,
          stoken,
          pdir_fid: pdirFid,
          force: '0',
          _page: page,
          _size: '50',
          _fetch_total: '1',
          _fetch_sub_dirs: '1',
          _sort: 'file_type:asc,updated_at:desc',
          ver: '2'
        }
      })
      const list = response.data?.list ?? []
      merged.push(...list)
      const total = Number(response.metadata?._total ?? 0)
      if (!list.length) break
      if (total && merged.length >= total) break
      page += 1
      if (page > 200) break
    }
    return merged
  }

  async mkdir(dirPath: string): Promise<{ fid: string; [key: string]: unknown }> {
    const response = await this.api<{ fid: string }>('POST', `${BASE_PC}/1/clouddrive/file`, {
      query: { pr: 'ucpro', fr: 'pc', uc_param_str: '' },
      json: {
        pdir_fid: '0',
        file_name: '',
        dir_path: dirPath,
        dir_init_lock: false
      }
    })
    return response.data
  }

  async pathList(paths: string[]): Promise<Array<{ fid: string; file_path: string }>> {
    if (!paths.length) return []
    const response = await this.api<Array<{ fid: string; file_path: string }>>('POST', `${BASE_PC}/1/clouddrive/file/info/path_list`, {
      query: { pr: 'ucpro', fr: 'pc' },
      json: { file_path: paths.slice(0, 50), namespace: '0' }
    })
    return response.data ?? []
  }

  async listDir(pdirFid: string): Promise<QuarkFileItem[]> {
    const merged: QuarkFileItem[] = []
    let page = 1
    for (;;) {
      const response = await this.api<{ list?: QuarkFileItem[] }>('GET', `${BASE_PC}/1/clouddrive/file/sort`, {
        query: {
          pr: 'ucpro',
          fr: 'pc',
          uc_param_str: '',
          pdir_fid: pdirFid,
          _page: page,
          _size: '50',
          _fetch_total: '1',
          _fetch_sub_dirs: '0',
          _sort: 'file_type:asc,updated_at:desc',
          fetch_all_file: '1',
          fetch_risk_file_name: '1'
        }
      })
      const list = response.data?.list ?? []
      merged.push(...list)
      const total = Number(response.metadata?._total ?? 0)
      if (!list.length) break
      if (total && merged.length >= total) break
      page += 1
      if (page > 500) break
    }
    return merged
  }

  async saveShare(input: {
    fidList: string[]
    fidTokenList: string[]
    toPdirFid: string
    pwdId: string
    stoken: string
  }): Promise<{ task_id: string }> {
    const response = await this.api<{ task_id: string }>('POST', `${BASE_PC}/1/clouddrive/share/sharepage/save`, {
      query: {
        pr: 'ucpro',
        fr: 'pc',
        uc_param_str: '',
        app: 'clouddrive',
        __dt: Math.floor(1000 + Math.random() * 4000),
        __t: Date.now()
      },
      json: {
        fid_list: input.fidList,
        fid_token_list: input.fidTokenList,
        to_pdir_fid: input.toPdirFid,
        pwd_id: input.pwdId,
        stoken: input.stoken,
        pdir_fid: '0',
        scene: 'link'
      }
    })
    if (!response.data?.task_id) throw new QuarkError(response.message || '转存任务创建失败')
    return response.data
  }

  async queryTask(taskId: string): Promise<QuarkTaskResult> {
    const started = Date.now()
    let retry = 0
    for (;;) {
      const response = await this.api<QuarkTaskResult>('GET', `${BASE_PC}/1/clouddrive/task`, {
        query: {
          pr: 'ucpro',
          fr: 'pc',
          uc_param_str: '',
          task_id: taskId,
          retry_index: retry,
          __dt: Math.floor(1000 + Math.random() * 4000),
          __t: Date.now()
        }
      })
      const data = response.data
      if (data?.status === 2) return data
      if (data?.status === 3) throw new QuarkError(`任务失败：${data.task_title || '未知原因'}`)
      if (Date.now() - started > 180000) throw new QuarkError('任务等待超时，请稍后重试')
      retry += 1
      await sleep(650)
    }
  }

  async fileDownload(fids: string[]): Promise<QuarkDownloadItem[]> {
    const { json, res } = await this.raw('POST', `${BASE_PC}/1/clouddrive/file/download`, {
      query: { pr: 'ucpro', fr: 'pc', uc_param_str: '' },
      json: { fids },
      timeout: 60000
    })
    const status = typeof json.status === 'number' ? json.status : res.status
    const code = typeof json.code === 'number' ? json.code : undefined
    if (status !== 200 || (code !== undefined && code !== 0)) {
      throw new QuarkError(json.message || `获取下载链接失败（status=${status}）`, { status, code })
    }
    const data = json.data as unknown
    if (Array.isArray(data)) return data as QuarkDownloadItem[]
    const maybe = data as { list?: QuarkDownloadItem[]; [key: string]: unknown } | null
    if (maybe?.list) return maybe.list
    return []
  }

  async deleteFiles(fids: string[]): Promise<{ task_id: string }> {
    const response = await this.api<{ task_id: string }>('POST', `${BASE_PC}/1/clouddrive/file/delete`, {
      query: { pr: 'ucpro', fr: 'pc', uc_param_str: '' },
      json: { action_type: 2, filelist: fids, exclude_fids: [] }
    })
    return response.data
  }

  async recycleList(page = 1, size = 100): Promise<Array<Record<string, unknown>>> {
    const response = await this.api<{ list?: Array<Record<string, unknown>> }>('GET', `${BASE_PC}/1/clouddrive/file/recycle/list`, {
      query: { _page: page, _size: size, pr: 'ucpro', fr: 'pc', uc_param_str: '' }
    })
    return response.data?.list ?? []
  }

  async recycleRemove(recordIds: string[]): Promise<void> {
    if (!recordIds.length) return
    await this.api('POST', `${BASE_PC}/1/clouddrive/file/recycle/remove`, {
      query: { uc_param_str: '', fr: 'pc', pr: 'ucpro' },
      json: { select_mode: 2, record_list: recordIds }
    })
  }

  async ensureDir(dirPath: string): Promise<string> {
    const normalized = dirPath.startsWith('/') ? dirPath : `/${dirPath}`
    const existing = await this.pathList([normalized])
    if (existing[0]?.fid) return existing[0].fid
    try {
      const created = await this.mkdir(normalized)
      if (created?.fid) return created.fid
    } catch {
      // 目录可能已存在但 path_list 未返回，继续走根目录查找
    }
    const again = await this.pathList([normalized])
    if (again[0]?.fid) return again[0].fid
    const root = await this.listDir('0')
    const name = normalized.split('/').filter(Boolean).pop() || ''
    const found = root.find((item) => item.dir && item.file_name === name)
    if (found?.fid) return found.fid
    throw new QuarkError(`创建云端目录失败：${normalized}`)
  }

  async deleteCloudDir(fid: string, permanent: boolean): Promise<void> {
    try {
      const result = await this.deleteFiles([fid])
      if (result?.task_id) {
        try {
          await this.queryTask(result.task_id)
        } catch {
          // 删除任务查询失败时仍尝试清理回收站
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!message.includes('已经删除')) throw error
    }
    if (!permanent) return

    // 回收站可能有多页记录，必须在所有页里找目标 fid，否则「永久删除」会静默失败
    let recordIds: string[] = []
    for (let attempt = 0; attempt < 4 && !recordIds.length; attempt += 1) {
      recordIds = await this.findRecycleRecords(fid)
      if (!recordIds.length) await sleep(500)
    }
    if (recordIds.length) await this.recycleRemove(recordIds)
  }

  private async findRecycleRecords(fid: string): Promise<string[]> {
    for (let page = 1; page <= 20; page += 1) {
      const records = await this.recycleList(page, 100)
      if (!records.length) return []
      const ids = records
        .filter((record) => record.fid === fid)
        .map((record) => String(record.record_id || ''))
        .filter(Boolean)
      if (ids.length) return ids
      if (records.length < 100) return []
    }
    return []
  }

  static parseShareUrl(input: string): { pwdId: string; passcode: string; shareUrl: string } {
    const text = input.trim()
    const pwdId = text.match(/\/s\/([0-9A-Za-z]+)/)?.[1]
    if (!pwdId) throw new QuarkError('无法识别分享链接，请粘贴 pan.quark.cn/s/... 格式的链接')
    let passcode = text.match(/[?&]pwd=([0-9A-Za-z]{4})/)?.[1] || ''
    if (!passcode) {
      passcode = text.match(/(?:提取码|访问码|密码)\s*[:：]?\s*([0-9A-Za-z]{4})/)?.[1] || ''
    }
    return {
      pwdId,
      passcode,
      shareUrl: `https://pan.quark.cn/s/${pwdId}`
    }
  }
}
