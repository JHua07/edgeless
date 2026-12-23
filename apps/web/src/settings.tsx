import type { ApiTokenInfo, SessionInfo } from '@edgeless/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HardDrive, KeyRound, LogOut, Monitor, Palette, Plus, Smartphone } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent, Ref } from 'react'
import { api, isUnauthorized } from './api'
import { describeDevice } from './device'
import { AndroidAppSettings } from './features/settings/android-app-settings'
import { BackupSettings } from './features/settings/backup-settings'
import { PolicySettings } from './features/settings/policy-settings'
import { ThemeSettings } from './features/settings/theme-settings'
import { UploadExamples } from './features/settings/upload-examples'
import { isAndroidNativeBridgeAvailable } from './lib/android-native'

const sessionsKey = ['sessions'] as const
export const tokensKey = ['tokens'] as const
const formatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
const tokenPurposes = {
  'upload:public': { option: '公开图床上传（PicGo / Typora）', badge: '图床上传' },
  'drops:write': { option: '中转站投递（iOS 快捷指令 / 脚本）', badge: '中转站投递' },
} satisfies Record<ApiTokenInfo['scope'], { option: string; badge: string }>

export type SettingsCategory = 'appearance' | 'sessions' | 'tokens' | 'storage' | 'client'

function Time({ value }: { value: number }) {
  const date = new Date(value)
  return <time dateTime={date.toISOString()}>{formatter.format(date)}</time>
}

export function Settings({ session, onSignOut, onCreateToken, creatingToken, nameInput, initialCategory = 'appearance' }: {
  session: SessionInfo
  onSignOut: () => void
  onCreateToken: (name: string, scope: ApiTokenInfo['scope']) => Promise<void>
  creatingToken: boolean
  nameInput: Ref<HTMLInputElement>
  initialCategory?: SettingsCategory
}) {
  const client = useQueryClient()
  const hasAndroidClient = isAndroidNativeBridgeAvailable()
  const [category, setCategory] = useState<SettingsCategory>(initialCategory)
  const sessions = useQuery({ queryKey: sessionsKey, queryFn: ({ signal }) => api.sessions(signal) })
  const tokens = useQuery({ queryKey: tokensKey, queryFn: ({ signal }) => api.tokens(signal) })
  const [name, setName] = useState('')
  const [scope, setScope] = useState<ApiTokenInfo['scope']>('upload:public')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ area: 'sessions' | 'tokens'; message: string } | null>(null)

  const categories: Array<{
    id: SettingsCategory
    label: string
    shortLabel: string
    description: string
    Icon: typeof Palette
  }> = [
    { id: 'appearance', label: '外观与主题', shortLabel: '外观', description: '热门主题预设与界面风格', Icon: Palette },
    { id: 'sessions', label: '设备与会话', shortLabel: '设备', description: '在线设备管理与退出登录', Icon: Monitor },
    { id: 'tokens', label: 'API 令牌与对接', shortLabel: '令牌', description: '图床上传与快捷指令令牌', Icon: KeyRound },
    { id: 'storage', label: '策略与数据备份', shortLabel: '存储', description: '留存策略与本地备份导出', Icon: HardDrive },
    ...(hasAndroidClient
      ? [{ id: 'client' as const, label: 'Android 客户端', shortLabel: '客户端', description: '检查更新与服务器切换', Icon: Smartphone }]
      : []),
  ]
  const activeCategory: SettingsCategory = category === 'client' && !hasAndroidClient ? 'appearance' : category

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
      if (!isUnauthorized(cause)) setError({ area, message })
    } finally {
      setBusy(null)
    }
  }

  function submitToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (creatingToken) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setError({ area: 'tokens', message: '请输入令牌名称。' })
      return
    }
    void run('tokens', 'create', '创建令牌失败，请重试。', async () => {
      await onCreateToken(trimmedName, scope)
      setName('')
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
    <div className="settings-shell">
      <nav className="settings-nav" aria-label="设置分类">
        {categories.map(({ id, label, shortLabel, description, Icon }) => {
          const active = activeCategory === id
          return (
            <button
              key={id}
              type="button"
              className="settings-nav-item"
              aria-current={active ? 'page' : undefined}
              data-active={active ? 'true' : undefined}
              onClick={() => setCategory(id)}>
              <span className="settings-nav-icon" aria-hidden="true"><Icon size={17} /></span>
              <span className="settings-nav-text">
                <span className="settings-nav-label">{label}</span>
                <span className="settings-nav-short">{shortLabel}</span>
                <span className="settings-nav-desc">{description}</span>
              </span>
            </button>
          )
        })}
      </nav>

      <div className="settings">
        {activeCategory === 'appearance' && <ThemeSettings />}

        {activeCategory === 'sessions' && (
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
        )}

        {activeCategory === 'tokens' && (
          <section className="settings-section" aria-labelledby="tokens-title">
            <div className="section-heading">
              <div className="section-icon"><KeyRound size={19} aria-hidden="true" /></div>
              <h2 id="tokens-title">API 令牌与图床对接</h2>
            </div>
            <form className="token-form" onSubmit={submitToken}>
              <label>令牌名称
                <input ref={nameInput} value={name} onChange={event => setName(event.target.value)}
                  autoComplete="off" required maxLength={100} placeholder="例如：图片上传脚本" />
              </label>
              <label>令牌用途
                <select value={scope} onChange={event => setScope(event.currentTarget.value as ApiTokenInfo['scope'])}>
                  <option value="upload:public">{tokenPurposes['upload:public'].option}</option>
                  <option value="drops:write">{tokenPurposes['drops:write'].option}</option>
                </select>
              </label>
              <button type="submit" className="button primary" disabled={busy !== null || creatingToken}>
                <Plus size={16} aria-hidden="true" />{creatingToken ? '正在创建…' : '创建令牌'}
              </button>
            </form>
            {error?.area === 'tokens' && <p className="error" role="alert">{error.message}</p>}
            {tokens.isPending && <p className="muted" role="status">正在加载令牌…</p>}
            {tokens.isError && (
              <div className="inline-status"><p className="error" role="alert">无法加载令牌列表。</p>
                <button className="button" disabled={tokens.isFetching} onClick={() => void tokens.refetch()}>重试</button>
              </div>
            )}
            {tokens.data?.length === 0 && <p className="muted">暂无 API 令牌。</p>}
            {!!tokens.data?.length && (
              <ul className="settings-list">
                {tokens.data.map(token => (
                  <li className="settings-row" key={token.id}>
                    <div className="row-details">
                      <div className="row-title"><h3>{token.name}</h3>
                        <span className="badge">{tokenPurposes[token.scope].badge}</span>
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
            <UploadExamples />
          </section>
        )}

        {activeCategory === 'storage' && (
          <>
            <PolicySettings />
            <BackupSettings />
          </>
        )}

        {activeCategory === 'client' && hasAndroidClient && <AndroidAppSettings />}
      </div>
    </div>
  )
}
