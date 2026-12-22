import type { SessionInfo } from '@edgeless/shared'
import * as Dialog from '@radix-ui/react-dialog'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, KeyRound, LogOut, Monitor, Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api, isUnauthorized } from './api'
import { describeDevice } from './device'

const sessionsKey = ['sessions'] as const
const tokensKey = ['tokens'] as const
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

function Time({ value }: { value: number }) {
  const date = new Date(value)
  return <time dateTime={date.toISOString()}>{formatter.format(date)}</time>
}

function TokenDialog({ token, onClose, restoreFocus }: {
  token: string | null
  onClose: () => void
  restoreFocus: () => void
}) {
  const [copyMessage, setCopyMessage] = useState('')
  const tokenInput = useRef<HTMLInputElement>(null)

  async function copy() {
    if (!token) return
    try {
      await navigator.clipboard.writeText(token)
      setCopyMessage('已复制')
    } catch {
      tokenInput.current?.focus()
      tokenInput.current?.select()
      setCopyMessage('无法自动复制，请手动复制已选中的令牌。')
    }
  }

  return (
    <Dialog.Root open={token !== null} onOpenChange={open => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog" onPointerDownOutside={event => event.preventDefault()} onCloseAutoFocus={event => {
          event.preventDefault()
          restoreFocus()
        }}>
          <Dialog.Title>图床令牌已创建</Dialog.Title>
          <Dialog.Description>请立即复制并妥善保管。关闭此窗口后，令牌将无法再次查看。</Dialog.Description>
          <Dialog.Close asChild><button className="icon-button dialog-close" aria-label="关闭"><X size={19} aria-hidden="true" /></button></Dialog.Close>
          <div className="token-form">
            <input className="token-value" ref={tokenInput} aria-label="新令牌" readOnly value={token ?? ''} spellCheck={false} />
            <button className="button primary" onClick={() => void copy()}><Copy size={16} aria-hidden="true" />复制</button>
          </div>
          <p className="copy-message" role="status">{copyMessage}</p>
          <Dialog.Close asChild><button className="button">完成</button></Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function Settings({ session, onSignOut }: { session: SessionInfo; onSignOut: () => void }) {
  const client = useQueryClient()
  const sessions = useQuery({ queryKey: sessionsKey, queryFn: ({ signal }) => api.sessions(signal) })
  const tokens = useQuery({ queryKey: tokensKey, queryFn: ({ signal }) => api.tokens(signal) })
  const [name, setName] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ area: 'sessions' | 'tokens'; message: string } | null>(null)
  const nameInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (isUnauthorized(sessions.error) || isUnauthorized(tokens.error)) onSignOut()
  }, [sessions.error, tokens.error, onSignOut])

  async function run(
    area: 'sessions' | 'tokens',
    action: string,
    message: string,
    operation: () => Promise<unknown>,
  ) {
    if (busy) return
    setBusy(action)
    setError(null)
    try {
      await operation()
    } catch (cause) {
      if (isUnauthorized(cause)) onSignOut()
      else setError({ area, message })
    } finally {
      setBusy(null)
    }
  }

  function submitToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError({ area: 'tokens', message: '请输入令牌名称。' })
      return
    }
    void run('tokens', 'create', '创建令牌失败，请重试。', async () => {
      const { token } = await api.createToken({ name: trimmedName })
      setSecret(token)
      setName('')
      void client.invalidateQueries({ queryKey: tokensKey })
    })
  }

  function removeSession(id: string) {
    void run('sessions', id, '无法将该设备踢下线，请重试。', async () => {
      await api.removeSession(id)
      if (id === session.id) onSignOut()
      else await client.invalidateQueries({ queryKey: sessionsKey })
    })
  }

  function revokeToken(id: string) {
    void run('tokens', id, '吊销令牌失败，请重试。', async () => {
      await api.revokeToken(id)
      await client.invalidateQueries({ queryKey: tokensKey })
    })
  }

  return (
    <div className="settings">
      <section className="settings-section" aria-labelledby="sessions-title">
        <div className="section-heading">
          <div className="section-icon"><Monitor size={19} aria-hidden="true" /></div>
          <h2 id="sessions-title">设备与会话管理</h2>
        </div>
        {sessions.isPending && <p className="muted" role="status">正在加载设备…</p>}
        {sessions.isError && (
          <div className="inline-status"><p className="error" role="alert">无法加载设备列表。</p>
            <button className="button" disabled={sessions.isFetching} onClick={() => void sessions.refetch()}>重试</button>
          </div>
        )}
        {sessions.data?.length === 0 && <p className="muted">暂无在线设备。</p>}
        {!!sessions.data?.length && (
          <ul className="settings-list">
            {sessions.data.map(device => (
              <li key={device.id} className="settings-row">
                <div className="row-details">
                  <div className="row-title"><h3>{device.deviceLabel}</h3>{device.isCurrent && <span className="badge active">当前设备</span>}</div>
                  <p className="muted">{describeDevice(device.userAgent)} <span aria-hidden="true">·</span> IP {device.ip || '未知'}</p>
                  <div className="timestamps">
                    <span>最近活跃 <Time value={device.lastSeenAt} /></span>
                    <span>到期时间 <Time value={device.expiresAt} /></span>
                  </div>
                </div>
                <button className="button danger" disabled={busy !== null} aria-label={`踢下线：${device.deviceLabel}`}
                  onClick={() => removeSession(device.id)}>{busy === device.id ? '正在处理…' : '踢下线'}</button>
              </li>
            ))}
          </ul>
        )}
        {error?.area === 'sessions' && <p className="error" role="alert">{error.message}</p>}
        <button className="button danger" disabled={busy !== null}
          onClick={() => void run('sessions', 'logout', '退出失败，请重试。', async () => {
            await api.logout()
            onSignOut()
          })}>
          <LogOut size={16} aria-hidden="true" />{busy === 'logout' ? '正在退出…' : '退出当前登录'}
        </button>
      </section>

      <section className="settings-section" aria-labelledby="tokens-title">
        <div className="section-heading">
          <div className="section-icon"><KeyRound size={19} aria-hidden="true" /></div>
          <h2 id="tokens-title">图床 API 令牌</h2>
        </div>
        <form className="token-form" onSubmit={submitToken}>
          <label>令牌名称
            <input ref={nameInput} value={name} onChange={event => setName(event.target.value)}
              autoComplete="off" required maxLength={100} placeholder="例如：图片上传脚本" />
          </label>
          <button type="submit" className="button primary" disabled={busy !== null}>
            <Plus size={16} aria-hidden="true" />{busy === 'create' ? '正在创建…' : '创建令牌'}
          </button>
        </form>
        {error?.area === 'tokens' && <p className="error" role="alert">{error.message}</p>}
        {tokens.isPending && <p className="muted" role="status">正在加载令牌…</p>}
        {tokens.isError && (
          <div className="inline-status"><p className="error" role="alert">无法加载令牌列表。</p>
            <button className="button" disabled={tokens.isFetching} onClick={() => void tokens.refetch()}>重试</button>
          </div>
        )}
        {tokens.data?.length === 0 && <p className="muted">暂无图床令牌。</p>}
        {!!tokens.data?.length && (
          <ul className="settings-list">
            {tokens.data.map(token => (
              <li className="settings-row" key={token.id}>
                <div className="row-details">
                  <div className="row-title"><h3>{token.name}</h3>
                    <span className={token.revokedAt === null ? 'badge active' : 'badge'}>{token.revokedAt === null ? '有效' : '已吊销'}</span>
                  </div>
                  <div className="timestamps">
                    <span>创建时间 <Time value={token.createdAt} /></span>
                    <span>最近使用 {token.lastUsedAt === null ? '尚未使用' : <Time value={token.lastUsedAt} />}</span>
                  </div>
                </div>
                {token.revokedAt === null && (
                  <button className="button danger" disabled={busy !== null} aria-label={`吊销：${token.name}`}
                    onClick={() => revokeToken(token.id)}>{busy === token.id ? '正在吊销…' : '吊销'}</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {secret !== null && <TokenDialog token={secret} onClose={() => setSecret(null)} restoreFocus={() => nameInput.current?.focus()} />}
    </div>
  )
}
