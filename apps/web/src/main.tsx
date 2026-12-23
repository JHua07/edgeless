import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, onUnauthorized } from './api'
import { openAuthChannel } from './auth-channel'
import { registerShareTarget } from './features/pwa/share-target'
import { syncAndroidSystemInsets } from './lib/android-native'
import { clearDocumentPreviewCache } from './lib/document-preview'
import { initTheme } from './lib/theme'
import { Login } from './login'
import { Shell } from './shell'
import './styles.css'
import './themes.css'

const authClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const authKey = ['auth', 'me'] as const

export function App() {
  const queryClient = useQueryClient()
  const channel = useRef<ReturnType<typeof openAuthChannel>>(undefined)
  const [sessionExpired, setSessionExpired] = useState(false)
  const session = useQuery({
    queryKey: authKey,
    queryFn: ({ signal }) => api.me(signal),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  })

  const clearSession = useCallback(() => {
    clearDocumentPreviewCache()
    void queryClient.cancelQueries({ queryKey: authKey })
    queryClient.setQueryData(authKey, null)
  }, [queryClient])

  useEffect(() => {
    const authChannel = openAuthChannel(clearSession)
    channel.current = authChannel
    const unsubscribe = onUnauthorized(() => {
      const wasSignedIn = Boolean(queryClient.getQueryData(authKey))
      clearSession()
      if (wasSignedIn) {
        setSessionExpired(true)
        authChannel?.signOut()
      }
    })
    return () => {
      unsubscribe()
      authChannel?.close()
      channel.current = undefined
    }
  }, [clearSession, queryClient])

  if (session.isPending) {
    return <main className="gate"><p className="inline-status" role="status"><LoaderCircle className="animate-spin" size={18} />正在检查登录状态…</p></main>
  }
  if (!session.data && session.isError) {
    return (
      <main className="gate">
        <div className="gate-message">
          <p role="alert">无法连接到 Edgeless。</p>
          <button className="button" disabled={session.isFetching} onClick={() => void session.refetch()}>重试</button>
        </div>
      </main>
    )
  }
  if (!session.data) return <Login sessionExpired={sessionExpired} onLogin={value => {
    setSessionExpired(false)
    queryClient.setQueryData(authKey, value)
  }} />

  return <>
    <Shell key={session.data.id} session={session.data} onSignOut={() => {
      clearSession()
      channel.current?.signOut()
    }} />
    {session.isError && <div className="share-status session-reconnect" role="status">
      网络连接异常，正在保留当前编辑内容，恢复后将自动同步。
      <button type="button" className="button" disabled={session.isFetching}
        onClick={() => void session.refetch()}>重试</button>
    </div>}
  </>
}

const root = typeof document === 'undefined' ? null : document.getElementById('root')
if (root) {
  initTheme()
  registerShareTarget()
  syncAndroidSystemInsets()
  createRoot(root).render(
    <StrictMode><QueryClientProvider client={authClient}><App /></QueryClientProvider></StrictMode>,
  )
}
