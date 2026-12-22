import type { AppSettings } from '@edgeless/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Shield } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '../../api'

const settingsKey = ['app-settings'] as const

export function PolicySettings() {
  const settings = useQuery({ queryKey: settingsKey, queryFn: ({ signal }) => api.settings(signal) })
  return (
    <section className="settings-section" aria-labelledby="policy-title">
      <div className="section-heading">
        <div className="section-icon"><Shield size={19} aria-hidden="true" /></div>
        <h2 id="policy-title">中转站保留策略与图床防盗链</h2>
      </div>
      {settings.isPending && <p className="muted" role="status">正在加载设置…</p>}
      {settings.isError && <div className="inline-status">
        <p className="error" role="alert">无法加载保留与防盗链设置。</p>
        <button className="button" onClick={() => void settings.refetch()}>重试</button>
      </div>}
      {settings.data && <PolicyForm settings={settings.data} />}
    </section>
  )
}

function PolicyForm({ settings }: { settings: AppSettings }) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<{
    count: string; days: string; domains: string; allowEmpty: boolean
  } | null>(null)
  const values = draft ?? {
    count: String(settings.dropMaxCount), days: String(settings.dropMaxDays),
    domains: settings.refererWhitelist.domains.join('\n'), allowEmpty: settings.refererWhitelist.allowEmpty,
  }
  const save = useMutation({
    mutationFn: api.updateSettings,
    onSuccess: updated => {
      client.setQueryData(settingsKey, updated)
      setDraft(null)
    },
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    save.mutate({
      dropMaxCount: Number(values.count), dropMaxDays: Number(values.days),
      refererWhitelist: {
        domains: [...new Set(values.domains.split(/\r?\n/).map(domain => domain.trim()).filter(Boolean))],
        allowEmpty: values.allowEmpty,
      },
    })
  }

  return (
    <form className="policy-form" onSubmit={submit}>
      <div className="policy-counts">
        <label>最大保留条数
          <input type="number" min={10} max={10000} required value={values.count} disabled={save.isPending}
            onChange={event => setDraft({ ...values, count: event.target.value })} />
        </label>
        <label>最长保留天数
          <input type="number" min={1} max={3650} required value={values.days} disabled={save.isPending}
            onChange={event => setDraft({ ...values, days: event.target.value })} />
        </label>
      </div>
      <label>Referer 白名单（每行一个域名）
        <textarea rows={4} value={values.domains} disabled={save.isPending}
          onChange={event => setDraft({ ...values, domains: event.target.value })} />
      </label>
      <label className="policy-toggle">
        <input type="checkbox" checked={values.allowEmpty} disabled={save.isPending}
          onChange={event => setDraft({ ...values, allowEmpty: event.target.checked })} />
        允许空 Referer
      </label>
      <p className="muted">Typora 和 Obsidian 加载外链图片时需要允许空 Referer。</p>
      <button className="button primary" type="submit" disabled={save.isPending || !draft}>{save.isPending ? '正在保存…' : '保存设置'}</button>
      {save.isSuccess && !draft && <p className="copy-message" role="status">设置已保存</p>}
      {save.isError && <p className="error" role="alert">保存失败，请检查条数、天数和白名单域名。</p>}
    </form>
  )
}
