const debug = process.env.EDGELESS_ANDROID_DEBUG === '1'
const rawUrl = (process.env.EDGELESS_APP_URL ?? '').trim()
let appUrl
if (rawUrl) {
  if (!/^https?:\/\/[^/@\\?#]+(?=[/?#]|$)/i.test(rawUrl) || /[\u0000-\u0020]/.test(rawUrl) || !URL.canParse(rawUrl)) {
    throw new Error('EDGELESS_APP_URL must be a valid absolute HTTP(S) URL without credentials.')
  }
  appUrl = new URL(rawUrl)
  if (appUrl.username || appUrl.password) throw new Error('EDGELESS_APP_URL cannot include credentials.')
  if (appUrl.protocol !== 'https:' && !debug) {
    throw new Error('EDGELESS_APP_URL must use HTTPS. HTTP requires EDGELESS_ANDROID_DEBUG=1 for local development.')
  }
}
const imgHost = (process.env.EDGELESS_IMG_DOMAIN ?? '').trim().toLowerCase()
if (imgHost && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(imgHost)) {
  throw new Error('EDGELESS_IMG_DOMAIN must be a hostname without a scheme, port, or wildcard.')
}

module.exports = {
  appId: 'app.edgeless.notes',
  appName: 'Edgeless',
  webDir: 'web-fallback',
  backgroundColor: '#F7F7F4',
  android: {
    allowMixedContent: false,
    captureInput: false,
    webContentsDebuggingEnabled: debug,
  },
  plugins: {
    SystemBars: { insetsHandling: 'disable', style: 'LIGHT' },
  },
  ...(appUrl
    ? {
        server: {
          url: appUrl.origin,
          cleartext: appUrl.protocol === 'http:',
          allowNavigation: [...new Set([appUrl.hostname, imgHost].filter(Boolean))],
          errorPath: 'offline.html',
        },
      }
    : {}),
}
