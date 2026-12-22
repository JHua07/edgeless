export function describeDevice(userAgent: string) {
  const browsers: [RegExp, string][] = [
    [/Edg(?:A|iOS)?\//i, 'Edge'],
    [/OPR\/|Opera/i, 'Opera'],
    [/Firefox\/|FxiOS\//i, 'Firefox'],
    [/Chrome\/|CriOS\//i, 'Chrome'],
    [/Safari\//i, 'Safari'],
  ]
  const platforms: [RegExp, string][] = [
    [/iPad|Macintosh.*Mobile/i, 'iPad'],
    [/iPhone|iPod/i, 'iPhone'],
    [/Android/i, 'Android'],
    [/Windows/i, 'Windows'],
    [/CrOS/i, 'ChromeOS'],
    [/Macintosh|Mac OS X/i, 'macOS'],
    [/Linux/i, 'Linux'],
  ]
  const browser = browsers.find(([pattern]) => pattern.test(userAgent))?.[1]
  const platform = platforms.find(([pattern]) => pattern.test(userAgent))?.[1]
  if (browser && platform) return `${browser} · ${platform}`
  return browser ?? platform ?? '未知设备'
}
