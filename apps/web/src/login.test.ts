import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeServerOrigin, probeServerHealth, readInitialServerOrigin, saveServerOrigin,
} from './lib/server-origin'

describe('web login server origin helpers', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('normalizes valid remote and local server addresses and rejects unsafe inputs', () => {
    expect(normalizeServerOrigin('notes.example.test')).toEqual({ ok: true, origin: 'https://notes.example.test' })
    expect(normalizeServerOrigin('https://NOTES.EXAMPLE.TEST:443/some/path')).toEqual({ ok: true, origin: 'https://notes.example.test' })
    expect(normalizeServerOrigin('localhost:3100')).toEqual({ ok: true, origin: 'http://localhost:3100' })
    expect(normalizeServerOrigin('192.168.1.20:3100')).toEqual({ ok: true, origin: 'http://192.168.1.20:3100' })
    expect(normalizeServerOrigin('http://notes.example.test').ok).toBe(false)
    expect(normalizeServerOrigin('javascript:alert(1)').ok).toBe(false)
    expect(normalizeServerOrigin('https://user:pass@notes.example.test').ok).toBe(false)
    expect(normalizeServerOrigin('   ').ok).toBe(false)
    expect(normalizeServerOrigin('http://staging.example.test', 'http://staging.example.test')).toEqual({
      ok: true, origin: 'http://staging.example.test',
    })
  })

  it('reads switched query param, Android bridge origin, or saved origin cleanly', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
    })

    // First visit on web without saved origin stays blank.
    vi.stubGlobal('window', {
      location: { origin: 'https://a.example.test', search: '', pathname: '/', hash: '' },
      history: { replaceState: vi.fn() },
    })
    expect(readInitialServerOrigin()).toBe('')

    // Saved origin is remembered on subsequent visits.
    saveServerOrigin('https://a.example.test')
    expect(readInitialServerOrigin()).toBe('https://a.example.test')

    // After switching to another server via ?switched=1, prefills target origin and cleans URL.
    const replaceState = vi.fn()
    vi.stubGlobal('window', {
      location: { origin: 'https://b.example.test', search: '?switched=1', pathname: '/', hash: '' },
      history: { replaceState },
    })
    expect(readInitialServerOrigin()).toBe('https://b.example.test')
    expect(replaceState).toHaveBeenCalledWith(null, '', '/')

    // Inside Android native bridge, prefills current origin automatically.
    store.clear()
    vi.stubGlobal('window', {
      location: { origin: 'https://c.example.test', search: '', pathname: '/', hash: '' },
      history: { replaceState: vi.fn() },
      edgelessNative: { postMessage: vi.fn(), onmessage: null },
    })
    expect(readInitialServerOrigin()).toBe('https://c.example.test')
  })

  it('probes /healthz with CORS and distinguishes ok, invalid, and unreachable responses', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, version: '0.1.0', uptime: 12 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: 'not-edgeless' }) })
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)

    expect(await probeServerHealth('https://a.example.test')).toEqual({ status: 'ok', version: '0.1.0' })
    expect(await probeServerHealth('https://b.example.test')).toEqual({ status: 'invalid' })
    expect(await probeServerHealth('https://c.example.test')).toEqual({ status: 'unreachable' })
    expect(fetchMock).toHaveBeenCalledWith(
      'https://a.example.test/healthz',
      expect.objectContaining({ mode: 'cors', credentials: 'omit', cache: 'no-store' }),
    )
  })
})
