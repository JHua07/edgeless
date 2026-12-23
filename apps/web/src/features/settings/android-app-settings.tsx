import { CheckCircle2, Download, ExternalLink, RefreshCw, Server, Smartphone } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  checkAndroidAppUpdate, getAndroidAppInfo, installAndroidAppUpdate,
  isAndroidNativeBridgeAvailable, openAndroidExternalUrl, openAndroidServerSetup,
  subscribeAndroidUpdateProgress,
} from '../../lib/android-native'
import type { AndroidAppInfo, AndroidUpdateInfo, AndroidUpdateProgress } from '../../lib/android-native'
import { formatBytes } from '../../lib/files'

export function AndroidAppSettings() {
  const isAndroid = isAndroidNativeBridgeAvailable()
  const [info, setInfo] = useState<AndroidAppInfo | null>(null)
  const [infoUnavailable, setInfoUnavailable] = useState(false)
  const [checking, setChecking] = useState(false)
  const [update, setUpdate] = useState<AndroidUpdateInfo | null>(null)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<AndroidUpdateProgress | null>(null)
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null)
  const operation = useRef<'check' | 'install' | null>(null)

  useEffect(() => {
    if (!isAndroid) return
    let cancelled = false
    void getAndroidAppInfo().then(data => {
      if (!cancelled) setInfo(data)
    }).catch(() => {
      if (!cancelled) setInfoUnavailable(true)
    })
    return () => { cancelled = true }
  }, [isAndroid])

  useEffect(() => {
    if (!isAndroid) return
    return subscribeAndroidUpdateProgress(next => {
      if (operation.current === 'install') setProgress(next)
    })
  }, [isAndroid])

  if (!isAndroid) return null

  async function handleCheckUpdate() {
    if (operation.current) return
    operation.current = 'check'
    setChecking(true)
    setUpdate(null)
    setMessage(null)
    setProgress(null)
    try {
      const result = await checkAndroidAppUpdate()
      setUpdate(result)
      if (!result.hasUpdate) {
        setMessage({ text: `当前已是最新版本（v${result.currentVersion}）。` })
      }
    } catch (error) {
      setMessage({
        text: error instanceof Error && error.message
          ? error.message
          : '检查更新失败，请确认网络可访问 GitHub 后重试。',
        error: true,
      })
    } finally {
      operation.current = null
      setChecking(false)
    }
  }

  async function handleInstallUpdate() {
    if (!update?.downloadUrl || operation.current) return
    operation.current = 'install'
    setInstalling(true)
    setMessage(null)
    setProgress({ event: 'update-progress', percent: 0, downloadedBytes: 0, totalBytes: update.assetSize ?? 0 })
    try {
      const result = await installAndroidAppUpdate(update.downloadUrl)
      if (!result.started) throw new Error('无法启动系统安装器，请重试。')
      setMessage({ text: '更新包已下载，请在弹出的系统安装界面确认安装。' })
    } catch (error) {
      setMessage({
        text: error instanceof Error && error.message ? error.message : '下载更新失败，请重试。',
        error: true,
      })
    } finally {
      operation.current = null
      setInstalling(false)
    }
  }

  const releasesUrl = update?.releaseUrl || update?.releasesUrl || info?.releasesUrl || 'https://github.com/JHua07/edgeless/releases'

  return (
    <section className="settings-section" aria-labelledby="android-app-title">
      <div className="section-heading">
        <div className="section-icon"><Smartphone size={19} aria-hidden="true" /></div>
        <h2 id="android-app-title">Android 客户端与更新</h2>
      </div>
      {info ? (
        <div className="row-details">
          <div className="row-title">
            <h3>当前版本 v{info.versionName}</h3>
            <span className="badge">Build {info.versionCode}</span>
            {update && !update.hasUpdate && <span className="badge active">已是最新</span>}
            {update?.hasUpdate && update.latestVersion && <span className="badge active">有新版本 v{update.latestVersion}</span>}
          </div>
          {info.serverUrl && <p className="muted">当前服务器：{info.serverUrl}</p>}
        </div>
      ) : infoUnavailable ? (
        <p className="muted">当前安装的 APK 为旧版外壳，暂不支持应用内检查更新，请前往 GitHub Releases 下载新版覆盖安装。</p>
      ) : (
        <p className="muted" role="status">正在读取客户端信息…</p>
      )}

      <div className="backup-actions">
        {!infoUnavailable && (
          <button type="button" className="button primary" disabled={checking || installing} onClick={() => void handleCheckUpdate()}>
            <RefreshCw size={15} aria-hidden="true" />{checking ? '正在检查更新…' : '检查更新'}
          </button>
        )}
        {info && !info.pinned && (
          <button type="button" className="button" disabled={installing} onClick={() => void openAndroidServerSetup().catch(() => {})}>
            <Server size={15} aria-hidden="true" />切换服务器
          </button>
        )}
        <button type="button" className="button" onClick={() => void openAndroidExternalUrl(releasesUrl).catch(() => {
          window.open(releasesUrl, '_blank', 'noopener,noreferrer')
        })}>
          <ExternalLink size={15} aria-hidden="true" />发布页
        </button>
      </div>

      {update?.hasUpdate && update.downloadUrl && (
        <div className="android-update-card">
          <div className="row-title">
            <strong>{update.releaseName || `Edgeless Android v${update.latestVersion}`}</strong>
            {typeof update.assetSize === 'number' && update.assetSize > 0 && (
              <span className="badge">{formatBytes(update.assetSize)}</span>
            )}
          </div>
          {update.releaseNotes && <pre className="android-update-notes">{update.releaseNotes.trim()}</pre>}
          {installing && progress && (
            <div className="drop-progress">
              <span>
                {progress.percent >= 0
                  ? `正在下载更新… ${progress.percent}%`
                  : `正在下载更新… ${formatBytes(progress.downloadedBytes)}`}
                {progress.totalBytes > 0 ? `（${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}）` : ''}
              </span>
              <span className="drop-progress-track" aria-hidden="true">
                <span data-indeterminate={progress.percent < 0}
                  style={progress.percent < 0 ? undefined : { width: `${progress.percent}%` }} />
              </span>
            </div>
          )}
          <button type="button" className="button primary" disabled={checking || installing} onClick={() => void handleInstallUpdate()}>
            <Download size={15} aria-hidden="true" />{installing ? '正在下载安装包…' : `下载并安装 v${update.latestVersion}`}
          </button>
        </div>
      )}

      {message && (
        <p className={message.error ? 'error' : 'copy-message'} role={message.error ? 'alert' : 'status'}>
          {!message.error && <CheckCircle2 size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 5 }} />}
          {message.text}
        </p>
      )}
    </section>
  )
}
