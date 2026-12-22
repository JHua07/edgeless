import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle } from 'lucide-react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { api } from './api'
import { Login } from './login'
import { Shell } from './shell'
import './styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const authKey = ['auth', 'me'] as const

function App() {
  const queryClient = useQueryClient()
  const session = useQuery({
    queryKey: authKey,
    queryFn: ({ signal }) => api.me(signal),
    staleTime: Infinity,
  })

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

  return <Shell key={session.data.id} session={session.data} onSignOut={() => queryClient.setQueryData(authKey, null)} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><QueryClientProvider client={client}><App /></QueryClientProvider></StrictMode>,
)
