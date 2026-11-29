import { useEffect, useState, type ReactNode } from 'react'
import type { AccountInfo, PublicConfig, QrLoginSession, SignStatus } from '../../../shared/types'
import { Badge, Button, Card, KeyValue, Modal, TextArea, TextInput, Switch, useToast } from '../components/ui'
import { Icon } from '../components/Icons'
import { formatBytes, formatDateTime, memberLabel } from '../utils'

interface AccountPageProps {
  config: PublicConfig
  signStatus: SignStatus | null
  onConfigChanged: (config: PublicConfig) => void
}

export function AccountPage({ config, signStatus, onConfigChanged }: AccountPageProps): ReactNode {
  const toast = useToast()
  const [cookie, setCookie] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [qrLoggingIn, setQrLoggingIn] = useState(false)
  const [qrSession, setQrSession] = useState<QrLoginSession | null>(null)
  const [qrStatus, setQrStatus] = useState('')
  const [info, setInfo] = useState<AccountInfo | null>(null)
  const [kps, setKps] = useState('')
  const [sign, setSign] = useState('')
  const [vcode, setVcode] = useState('')
  const [auto, setAuto] = useState(config.checkin.auto)
  const [time, setTime] = useState(config.checkin.time)
  const [saving, setSaving] = useState(false)
  const [signing, setSigning] = useState(false)
  const [showHelp, setShowHelp] = useState(false)

  useEffect(() => {
    setAuto(config.checkin.auto)
    setTime(config.checkin.time)
  }, [config.checkin.auto, config.checkin.time])

  const verify = async (): Promise<void> => {
    setVerifying(true)
    try {
      const result = await window.api.account.verify(cookie.trim() || undefined)
      setInfo(result)
      setCookie('')
      toast(`CK 校验成功：${result.nickname}`, 'success')
      onConfigChanged(await window.api.config.get())
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setVerifying(false)
    }
  }

  const startQrLogin = async (): Promise<void> => {
    setQrLoggingIn(true)
    try {
      if (qrSession) await window.api.account.qrCancel(qrSession.sessionId)
      const session = await window.api.account.qrStart()
      setQrSession(session)
      setQrStatus('等待扫码')
      toast('请使用夸克 App 扫描二维码', 'info')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setQrLoggingIn(false)
    }
  }

  useEffect(() => {
    if (!qrSession) return undefined
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const sessionId = qrSession.sessionId

    const poll = async (): Promise<void> => {
      try {
        const result = await window.api.account.qrPoll(sessionId)
        if (cancelled) return
        if (result.status === 'confirmed' && result.account) {
          setInfo(result.account)
          setCookie('')
          onConfigChanged(await window.api.config.get())
          setQrSession(null)
          setQrStatus('')
          toast(`扫码登录成功：${result.account.nickname}`, 'success')
          return
        }
        if (result.status === 'expired' || result.status === 'error') {
          setQrStatus(result.message || (result.status === 'expired' ? '二维码已过期' : '登录失败'))
          return
        }
        setQrStatus('等待手机确认')
        timer = setTimeout(() => void poll(), 1500)
      } catch (error) {
        if (!cancelled) setQrStatus(error instanceof Error ? error.message : String(error))
      }
    }

    void poll()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
      void window.api.account.qrCancel(sessionId)
    }
  }, [qrSession, onConfigChanged])
  const saveSign = async (): Promise<void> => {
    setSaving(true)
    try {
      const checkin: NonNullable<Parameters<typeof window.api.config.update>[0]>['checkin'] = {
        auto,
        time
      }
      if (kps.trim()) checkin.kps = kps.trim()
      if (sign.trim()) checkin.sign = sign.trim()
      if (vcode.trim()) checkin.vcode = vcode.trim()
      const updated = await window.api.config.update({ checkin })
      onConfigChanged(updated)
      setKps('')
      setSign('')
      setVcode('')
      toast('签到设置已保存', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setSaving(false)
    }
  }

  const clearSign = async (): Promise<void> => {
    if (!window.confirm('清除已保存的签到参数？清除后自动签到会停止。')) return
    try {
      const updated = await window.api.config.update({ checkin: { clear: true, auto: false } })
      onConfigChanged(updated)
      toast('签到参数已清除', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  const signNow = async (): Promise<void> => {
    setSigning(true)
    try {
      const params =
        kps.trim() && sign.trim() && vcode.trim()
          ? { kps: kps.trim(), sign: sign.trim(), vcode: vcode.trim() }
          : undefined
      const result = await window.api.checkin.now(params)
      if (result.success) {
        setKps('')
        setSign('')
        setVcode('')
      }
      onConfigChanged(await window.api.config.get())
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setSigning(false)
    }
  }

  const nickname = info?.nickname || config.account.nickname
  const member = memberLabel(config.account.memberType)
  const cookieKind = signStatus?.cookieKind ?? 'none'
  const signReady = config.checkin.configured
  const signBadgeText = signReady ? '参数已配置' : cookieKind === 'pc' ? 'PC 端 CK 无法签到' : '参数未配置'

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>账号与签到</h1>
          <p>CK 用于转存和下载；若 CK 中包含 kps / sign / vcode，客户端会自动用于签到，也可在下方单独填写。</p>
        </div>
      </div>

      <div className="grid grid-2">
        <Card
          title="夸克 CK"
          subtitle="推荐扫码登录自动获取，也可从浏览器复制完整 Cookie"
          actions={<Badge tone={config.account.cookieSet ? 'success' : 'warn'} dot>{config.account.cookieSet ? '已配置' : '未配置'}</Badge>}
        >
          <div className="account-row">
            <div className="avatar">{nickname ? nickname.slice(0, 1) : 'Q'}</div>
            <div className="account-main">
              <strong>{nickname || '尚未连接账号'}</strong>
              <span>{config.account.cookieSet ? 'CK 已加密保存在本机' : '请粘贴 CK 后点击校验'}</span>
            </div>
            <Badge tone={member.tone} dot>
              {member.text}
            </Badge>
          </div>

          {config.account.totalCapacity > 0 ? (
            <KeyValue label="空间占用">
              {formatBytes(config.account.useCapacity)} / {formatBytes(config.account.totalCapacity)}
            </KeyValue>
          ) : null}

          {config.account.memberType === 'NORMAL' ? (
            <div className="notice notice-warn">
              <Icon name="alert" size={16} />
              <span>
                当前账号是普通用户，夸克对大文件/4K 视频通常限速到 200–300KB/s。任务页可尝试“换节点”；仍慢通常需要升级 SVIP。
              </span>
            </div>
          ) : null}

          <TextArea
            label="Cookie"
            rows={5}
            value={cookie}
            onChange={(event) => setCookie(event.target.value)}
            placeholder={
              config.account.cookieSet
                ? '已配置。留空表示不修改；粘贴新的 CK 可覆盖。'
                : '粘贴完整 Cookie，例如：__pus=...; __puus=...; ...'
            }
            hint="必须包含 __pus、__puus 等登录字段；不要只粘贴 __pus。"
          />
          <div className="row-actions">
            <Button variant="primary" icon="qr" loading={qrLoggingIn} onClick={() => void startQrLogin()}>
              扫码登录获取 CK
            </Button>
            <Button variant="outline" icon="shield" loading={verifying} onClick={() => void verify()}>
              校验并保存
            </Button>
            <Button
              variant="ghost"
              icon="copy"
              onClick={() =>
                void navigator.clipboard
                  .readText()
                  .then(setCookie)
                  .catch((error) =>
                    toast(`读取剪贴板失败：${error instanceof Error ? error.message : String(error)}`, 'error')
                  )
              }
            >
              从剪贴板粘贴
            </Button>
          </div>
          <div className="notice">
            <Icon name="shield" size={16} />
            <span>CK 使用 Windows DPAPI 加密存储，只发送给夸克官方接口；PanHub 只接收搜索关键词。</span>
          </div>
        </Card>

        <Card
          title="每日签到"
          subtitle="签到参数可从完整 CK 自动识别，也可手动填写"
          actions={
            <Badge tone={signReady ? 'success' : 'warn'} dot>
              {signBadgeText}
            </Badge>
          }
        >
          {cookieKind === 'pc' ? (
            <div className="notice notice-warn">
              <Icon name="alert" size={16} />
              <span>
                当前 CK 来自 PC 网页端，不含移动端签到参数（kps / sign / vcode）。夸克签到接口只认这三个参数，参考项目同样是从 CK
                中提取它们、缺失就跳过签到。请粘贴能签到的那份完整 CK，或在下方手动填写三个参数。
              </span>
            </div>
          ) : null}
          <div className="form-grid">
            <TextInput
              label="kps"
              value={kps}
              onChange={(event) => setKps(event.target.value)}
              placeholder={config.checkin.configured ? '已配置，留空不修改' : '手机端抓包的 kps'}
            />
            <TextInput
              label="sign"
              value={sign}
              onChange={(event) => setSign(event.target.value)}
              placeholder={config.checkin.configured ? '已配置，留空不修改' : '手机端抓包的 sign'}
            />
            <TextInput
              label="vcode"
              value={vcode}
              onChange={(event) => setVcode(event.target.value)}
              placeholder={config.checkin.configured ? '已配置，留空不修改' : '手机端抓包的 vcode'}
            />
          </div>
          <div className="inline-settings">
            <Switch checked={auto} onChange={setAuto} label="打开客户端自动签到" />
            <label className="time-field">
              <span>每日时间</span>
              <input
                type="time"
                className="input time-input"
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
            </label>
          </div>
          <div className="row-actions">
            <Button variant="primary" icon="check" loading={saving} onClick={() => void saveSign()}>
              保存签到设置
            </Button>
            <Button variant="outline" icon="spark" loading={signing} onClick={() => void signNow()}>
              立即签到
            </Button>
            {config.checkin.configured ? (
              <Button variant="ghost" icon="trash" onClick={() => void clearSign()}>
                清除参数
              </Button>
            ) : null}
          </div>

          <div className="sign-status">
            <KeyValue label="自动签到">{signStatus?.auto ? `每天 ${signStatus.time}` : '已关闭'}</KeyValue>
            <KeyValue label="最近签到">{signStatus?.lastDate ? formatDateTime(`${signStatus.lastDate}T00:00:00`) : '暂无记录'}</KeyValue>
            <KeyValue label="结果">{signStatus?.lastResult || '暂无'}</KeyValue>
            {signStatus?.todaySigned ? <Badge tone="success" dot>今日已签到</Badge> : <Badge tone="neutral">今日未签到</Badge>}
          </div>
        </Card>
      </div>

      <Card
        title="如何获取签到参数"
        subtitle="优先从完整 CK 自动识别，也可手机端抓包"
        actions={
          <Button size="sm" variant="ghost" icon="chevron" onClick={() => setShowHelp((value) => !value)}>
            {showHelp ? '收起' : '展开'}
          </Button>
        }
      >
        {showHelp ? (
          <>
            <p className="muted">
              参考项目 quark-auto-save 的做法是把 kps / sign / vcode 三个字段附在 CK 后面。把那份完整 CK
              整体粘贴到上方 CK 输入框并保存，客户端会自动识别签到参数，无需再单独填写。
            </p>
            <ol className="help-list">
              <li>方式一：确认参考项目里能签到的完整 CK（包含 kps / sign / vcode 字段），整体粘贴到上方 CK 框并校验保存。</li>
              <li>方式二：手机打开夸克 App → 会员中心 → 每日福利，用 ProxyPin / Mitmproxy / Fiddler 抓包。</li>
              <li>找到 `drive-m.quark.cn/1/clouddrive/capacity/growth/info` 的 GET 请求。</li>
              <li>复制 URL 里的 `kps`、`sign`、`vcode`，填到上方对应输入框。</li>
              <li>点击「立即签到」验证；成功后再打开「自动签到」。</li>
            </ol>
          </>
        ) : (
          <p className="muted">
            把含 kps / sign / vcode 的完整 CK 粘贴到上方即可自动识别；也可以手动填写三个参数。
            参考项目 quark-auto-save 的 do_sign 同样先判断这三个参数，缺失就跳过签到（打印「移动端参数未设置」），
            所以只有 PC 端 CK 时任何客户端都无法签到。
          </p>
        )}
        <div className="notice notice-warn">
          <Icon name="alert" size={16} />
          <span>签到参数和 CK 一样会过期。若签到失败，请重新抓包获取最新参数。</span>
        </div>
      </Card>
      <Modal
        open={Boolean(qrSession)}
        title="夸克扫码登录"
        onClose={() => setQrSession(null)}
        footer={
          <>
            <Button variant="outline" icon="refresh" onClick={() => void startQrLogin()}>
              重新生成二维码
            </Button>
            <Button variant="primary" onClick={() => setQrSession(null)}>
              关闭
            </Button>
          </>
        }
      >
        <div className="qr-login-panel">
          {qrSession ? <img className="qr-login-image" src={qrSession.imageDataUrl} alt="夸克登录二维码" /> : null}
          <strong>{qrStatus || '等待扫码'}</strong>
          <span>打开夸克 App，使用扫一扫，并在手机上确认登录。</span>
          <span className="muted">二维码约 5 分钟有效，登录成功后会自动校验并保存 CK。</span>
        </div>
      </Modal>
    </div>
  )
}
