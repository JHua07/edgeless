import type { CapacitorConfig } from '@capacitor/cli'

const rawUrl = (process.env.EDGELESS_APP_URL ?? '').trim().replace(/\/+$/, '')
const appUrl = rawUrl ? new URL(rawUrl) : null
const imgHost = (process.env.EDGELESS_IMG_DOMAIN ?? '').trim()

const allowNavigation: string[] = []
if (appUrl) allowNavigation.push(appUrl.hostname)
if (imgHost && !allowNavigation.includes(imgHost)) allowNavigation.push(imgHost)

const config: CapacitorConfig = {
  appId: 'app.edgeless.notes',
  appName: 'Edgeless',
  webDir: 'web-fallback',
  backgroundColor: '#F7F7F4',
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: process.env.EDGELESS_ANDROID_DEBUG === '1',
  },
  ...(appUrl
    ? {
        server: {
          url: appUrl.origin,
          cleartext: appUrl.protocol === 'http:',
          allowNavigation,
          errorPath: 'offline.html',
        },
      }
    : {}),
}

export default config
