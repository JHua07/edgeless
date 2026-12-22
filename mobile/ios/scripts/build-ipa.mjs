import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'

if (process.platform !== 'darwin') {
  throw new Error('Building an iOS .ipa requires macOS with Xcode (use GitHub Actions workflow `.github/workflows/ios-ipa.yml` on Windows/Linux).')
}

const rootDir = resolve(import.meta.dirname, '..')
const iosDir = join(rootDir, 'ios', 'App')
const outDir = join(rootDir, 'out')
const derivedDir = join(rootDir, '.xcode-build')
const payloadDir = join(outDir, 'Payload')

function run(cmd, args, cwd = rootDir) {
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: process.env })
  if (res.status !== 0) process.exit(res.status ?? 1)
}

if (!existsSync(iosDir)) {
  run('pnpm', ['exec', 'cap', 'add', 'ios'])
}
run('node', ['scripts/prepare-ios.mjs'])
run('pnpm', ['exec', 'cap', 'sync', 'ios'])

const workspace = join(iosDir, 'App.xcworkspace')
const project = join(iosDir, 'App.xcodeproj')
const buildTarget = existsSync(workspace) ? ['-workspace', workspace] : ['-project', project]

rmSync(derivedDir, { recursive: true, force: true })
run('xcodebuild', [
  ...buildTarget,
  '-scheme', 'App',
  '-configuration', 'Release',
  '-sdk', 'iphoneos',
  '-derivedDataPath', derivedDir,
  'CODE_SIGNING_ALLOWED=NO',
  'CODE_SIGNING_REQUIRED=NO',
  'CODE_SIGN_IDENTITY=',
  'build',
])

const appBundle = join(derivedDir, 'Build', 'Products', 'Release-iphoneos', 'App.app')
if (!existsSync(appBundle)) {
  throw new Error(`Expected built App.app at ${appBundle}`)
}

rmSync(payloadDir, { recursive: true, force: true })
mkdirSync(payloadDir, { recursive: true })
run('cp', ['-R', appBundle, join(payloadDir, 'Edgeless.app')])

const ipaPath = join(outDir, 'edgeless-ios-unsigned.ipa')
rmSync(ipaPath, { force: true })
run('zip', ['-qry', ipaPath, 'Payload'], outDir)
rmSync(payloadDir, { recursive: true, force: true })
rmSync(derivedDir, { recursive: true, force: true })

console.log(`IPA_OUTPUT=${ipaPath}`)
