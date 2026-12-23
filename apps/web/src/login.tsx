import type { SessionInfo } from '@edgeless/shared'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { api, loginErrorMessage } from './api'
import { BrandMark } from './brand-mark'
import { describeDevice } from './device'

export function Login({ onLogin, sessionExpired }: { onLogin: (session: SessionInfo) => void; sessionExpired?: boolean }) {
  const [password, setPassword] = useState('')
  const [deviceLabel, setDeviceLabel] = useState(() => describeDevice(navigator.userAgent))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setError('')
    setBusy(true)
    try {
      onLogin(await api.login({ password, deviceLabel: deviceLabel.trim() || undefined }))
    } catch (cause) {
      setError(loginErrorMessage(cause))
    } finally {
      setBusy(false)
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
          <label>密码
            <input type="password" autoComplete="current-password" required maxLength={1024}
              value={password} onChange={event => setPassword(event.target.value)} disabled={busy} />
          </label>
          <label>设备名称
            <input type="text" maxLength={100} autoComplete="off" value={deviceLabel}
              onChange={event => setDeviceLabel(event.target.value)} disabled={busy} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="button primary" disabled={busy} type="submit">
            {busy ? '正在登录…' : '登录'}
            {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}
          </button>
        </form>
      </section>
    </main>
  )
}
