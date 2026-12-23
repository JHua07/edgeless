import type { SessionInfo } from '@edgeless/shared'
import { ArrowRight, ExternalLink, LoaderCircle, Server } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { api, loginErrorMessage } from './api'
import { BrandMark } from './brand-mark'
import { describeDevice } from './device'
import {
  normalizeServerOrigin, probeServerHealth, readInitialServerOrigin, saveServerOrigin,
} from './lib/server-origin'

export function Login({ onLogin, sessionExpired }: { onLogin: (session: SessionInfo) => void; sessionExpired?: boolean }) {
  const currentOrigin = typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
    ? window.location.origin
    : ''
  const [serverInput, setServerInput] = useState(readInitialServerOrigin)
  const [password, setPassword] = useState('')
  const [deviceLabel, setDeviceLabel] = useState(() => describeDevice(navigator.userAgent))
  const [busy, setBusy] = useState<'login' | 'probe' | null>(null)
  const [error, setError] = useState('')
  const [fallbackOrigin, setFallbackOrigin] = useState<string | null>(null)

  const parsedServer = serverInput.trim() ? normalizeServerOrigin(serverInput, currentOrigin || undefined) : null
  const isRemoteSwitch = Boolean(parsedServer?.ok && currentOrigin && parsedServer.origin !== currentOrigin)
  const matchesCurrent = Boolean(parsedServer?.ok && currentOrigin && parsedServer.origin === currentOrigin)

  function navigateToServer(origin: string) {
    saveServerOrigin(origin)
    window.location.assign(`${origin}/?switched=1`)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    setFallbackOrigin(null)

    const checked = normalizeServerOrigin(serverInput, currentOrigin || undefined)
    if (!checked.ok) {
      setError(checked.error)
      return
    }

    if (currentOrigin && checked.origin !== currentOrigin) {
      setBusy('probe')
      try {
        const probe = await probeServerHealth(checked.origin)
        if (probe.status === 'ok') {
          navigateToServer(checked.origin)
          return
        }
        if (probe.status === 'invalid') {
          setError('目标地址不是有效的 Edgeless 服务器，请检查后再试。')
          return
        }
        setError('无法校验目标服务器连通性（可能网络不可达或目标为旧版服务）。')
        setFallbackOrigin(checked.origin)
      } finally {
        setBusy(null)
      }
      return
    }

    if (!password) {
      setError('请输入登录密码')
      return
    }

    setBusy('login')
    try {
      saveServerOrigin(checked.origin)
      onLogin(await api.login({ password, deviceLabel: deviceLabel.trim() || undefined }))
    } catch (cause) {
      setError(loginErrorMessage(cause))
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="gate">
      <section className="login-card" aria-labelledby="login-title">
        <div className="brand-icon"><BrandMark size={34} /></div>
        <h1 id="login-title">登录 Edgeless</h1>
        <p className="login-subtitle">无限画布笔记 · 跨设备中转 · 私有图床</p>
        {sessionExpired && <p className="login-notice error" role="alert">登录已失效，请重新登录。</p>}
        <form className="form-stack" onSubmit={submit}>
          <label>
            <span className="login-field-head">
              <span className="login-field-label"><Server size={14} aria-hidden="true" />服务器地址</span>
              {currentOrigin && !matchesCurrent && (
                <button type="button" className="login-fill-current" disabled={busy !== null}
                  onClick={() => { setServerInput(currentOrigin); setError(''); setFallbackOrigin(null) }}>
                  使用当前地址
                </button>
              )}
            </span>
            <input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              required placeholder="https://notes.example.com" value={serverInput}
              onChange={event => { setServerInput(event.target.value); setFallbackOrigin(null) }}
              disabled={busy !== null} />
          </label>
          {isRemoteSwitch ? (
            <p className="login-switch-hint">
              将验证并前往 <strong>{parsedServer?.ok ? parsedServer.origin : ''}</strong> 登录（密码不会发送到当前站点）。
            </p>
          ) : (
            <>
              <label>密码
                <input type="password" autoComplete="current-password" required maxLength={1024}
                  value={password} onChange={event => setPassword(event.target.value)} disabled={busy !== null} />
              </label>
              <label>设备名称
                <input type="text" maxLength={100} autoComplete="off" value={deviceLabel}
                  onChange={event => setDeviceLabel(event.target.value)} disabled={busy !== null} />
              </label>
            </>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          {fallbackOrigin && (
            <button type="button" className="button" disabled={busy !== null}
              onClick={() => navigateToServer(fallbackOrigin)}>
              <ExternalLink size={15} aria-hidden="true" />仍前往 {fallbackOrigin} 登录
            </button>
          )}
          <button className="button primary" disabled={busy !== null} type="submit">
            {busy === 'probe'
              ? '正在验证服务器…'
              : busy === 'login'
                ? '正在登录…'
                : isRemoteSwitch
                  ? '连接并前往登录'
                  : '登录'}
            {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
          </button>
        </form>
      </section>
    </main>
  )
}
