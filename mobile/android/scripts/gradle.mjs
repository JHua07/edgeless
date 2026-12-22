import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const rootDir = resolve(import.meta.dirname, '..')
const androidDir = join(rootDir, 'android')
const outDir = join(rootDir, 'out')
const task = process.argv[2] || 'assembleDebug'

function detectSdkDir() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.platform === 'win32' && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : null,
    join(homedir(), 'Android', 'Sdk'),
    join(homedir(), 'Library', 'Android', 'sdk'),
  ].filter(Boolean)

  for (const dir of candidates) {
    if (existsSync(dir)) return dir
  }
  throw new Error('Android SDK not found. Set ANDROID_HOME or install Android Command-line Tools.')
}

const sdkDir = detectSdkDir()
const escapedSdk = sdkDir.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
writeFileSync(join(androidDir, 'local.properties'), `sdk.dir=${escapedSdk}\n`, 'utf8')

const isWin = process.platform === 'win32'
const gradlew = isWin ? join(androidDir, 'gradlew.bat') : join(androidDir, 'gradlew')
const env = { ...process.env, ANDROID_HOME: sdkDir, ANDROID_SDK_ROOT: sdkDir }

const result = spawnSync(gradlew, [task, '--no-daemon'], {
  cwd: androidDir,
  env,
  stdio: 'inherit',
  shell: isWin,
})

if (result.status !== 0) {
  process.exit(result.status ?? 1)
}

mkdirSync(outDir, { recursive: true })
const apkCandidates = [
  { src: join(androidDir, 'app/build/outputs/apk/release/app-release.apk'), dst: join(outDir, 'edgeless-release.apk') },
  { src: join(androidDir, 'app/build/outputs/apk/release/app-release-unsigned.apk'), dst: join(outDir, 'edgeless-release-unsigned.apk') },
  { src: join(androidDir, 'app/build/outputs/apk/debug/app-debug.apk'), dst: join(outDir, 'edgeless-debug.apk') },
]

for (const { src, dst } of apkCandidates) {
  if (existsSync(src)) {
    copyFileSync(src, dst)
    console.log(`APK_OUTPUT=${dst}`)
  }
}
