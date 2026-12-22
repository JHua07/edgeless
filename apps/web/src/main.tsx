import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { StrictMode, useCallback, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { api, onUnauthorized } from './api'
import { openAuthChannel } from './auth-channel'
import { Login } from './login'
import { Shell } from './shell'
import './styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const authKey = ['auth', 'me'] as const

function App() {
  const queryClient = useQueryClient()
  const channel = useRef<ReturnType<typeof openAuthChannel>>(undefined)
  const session = useQuery({
    queryKey: authKey,
    queryFn: ({ signal }) => api.me(signal),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  })

  const clearSession = useCallback(() => {
    void queryClient.cancelQueries()
    queryClient.removeQueries({ predicate: query => query.queryKey[0] !== authKey[0] })
    queryClient.setQueryData(authKey, null)
  }, [queryClient])

  useEffect(() => {
    const authChannel = openAuthChannel(clearSession)
    channel.current = authChannel
    const unsubscribe = onUnauthorized(() => {
      const wasSignedIn = Boolean(queryClient.getQueryData(authKey))
      clearSession()
      if (wasSignedIn) authChannel?.signOut()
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
  if (session.isError) {
    return (
      <main className="gate">
        <div className="gate-message">
          <p role="alert">无法连接到 Edgeless。</p>
          <button className="button" disabled={session.isFetching} onClick={() => void session.refetch()}>重试</button>
        </div>
      </main>
    )
  }
  if (!session.data) return <Login onLogin={value => queryClient.setQueryData(authKey, value)} />

  return <Shell key={session.data.id} session={session.data} onSignOut={() => {
    clearSession()
    channel.current?.signOut()
  }} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><App /></QueryClientProvider></StrictMode>,
)
