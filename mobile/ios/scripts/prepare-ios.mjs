import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const rootDir = resolve(import.meta.dirname, '..')
const iosAppDir = join(rootDir, 'ios', 'App', 'App')
const plistPath = join(iosAppDir, 'Info.plist')
const iconSource = join(rootDir, 'assets', 'app-icon-1024.png')
const iconSetDir = join(iosAppDir, 'Assets.xcassets', 'AppIcon.appiconset')

if (!existsSync(plistPath)) {
  throw new Error('iOS project not found. Run `pnpm exec cap add ios` first.')
}

let plist = readFileSync(plistPath, 'utf8')
const ensureKey = (key, xmlValue) => {
  if (plist.includes(`<key>${key}</key>`)) return
  plist = plist.replace('</dict>\n</plist>', `\t<key>${key}</key>\n\t${xmlValue}\n</dict>\n</plist>`)
}

ensureKey('UIStatusBarStyle', '<string>UIStatusBarStyleDarkContent</string>')
ensureKey('UIViewControllerBasedStatusBarAppearance', '<false/>')
ensureKey('NSPhotoLibraryAddUsageDescription', '<string>保存导出的画布图片与文件到相册</string>')
ensureKey('NSPhotoLibraryUsageDescription', '<string>从相册选择图片上传到笔记本、图库或中转站</string>')
ensureKey('NSCameraUsageDescription', '<string>拍照并直接上传到笔记本或中转站</string>')
ensureKey('UIRequiresFullScreen', '<false/>')

const versionName = process.env.EDGELESS_VERSION_NAME || '1.0.0'
const versionCode = process.env.EDGELESS_VERSION_CODE || '1'
plist = plist
  .replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${versionName}$2`)
  .replace(/(<key>CFBundleVersion<\/key>\s*<string>)[^<]*(<\/string>)/, `$1${versionCode}$2`)

writeFileSync(plistPath, plist, 'utf8')

if (existsSync(iconSource)) {
  mkdirSync(iconSetDir, { recursive: true })
  const targetIcon = join(iconSetDir, 'AppIcon-512@2x.png')
  copyFileSync(iconSource, targetIcon)
  writeFileSync(
    join(iconSetDir, 'Contents.json'),
    JSON.stringify({
      images: [
        {
          filename: 'AppIcon-512@2x.png',
          idiom: 'universal',
          platform: 'ios',
          size: '1024x1024',
        },
      ],
      info: { author: 'xcode', version: 1 },
    }, null, 2) + '\n',
    'utf8',
  )
}

console.log('IOS_PROJECT_PREPARED_OK')
