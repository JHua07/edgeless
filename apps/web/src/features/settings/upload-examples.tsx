import { Code2, Copy, Smartphone } from 'lucide-react'
import { useState } from 'react'

export function UploadExamples() {
  const [message, setMessage] = useState('')
  const endpoint = `${window.location.origin}/api/v1/upload`
  const dropsEndpoint = `${window.location.origin}/api/v1/drops`
  const picgo = JSON.stringify({
    url: endpoint,
    paramName: 'file',
    jsonPath: 'url',
    customHeader: JSON.stringify({ Authorization: 'Bearer <TOKEN>' }),
  }, null, 2)
  const curl = `curl --fail --silent --show-error -H "Authorization: Bearer <TOKEN>" -F "file=@./image.png" "${endpoint}"`
  const typora = `sh -c 'set -e; for file do curl --fail --silent --show-error -H "Authorization: Bearer <TOKEN>" -F "file=@$file" "${endpoint}" | jq -er ".url"; done' edgeless`
  const iosShortcutGuide = [
    '先在设置中创建「中转站投递 (drops:write)」令牌。',
    `接口地址：${dropsEndpoint}`,
    `请求方法：POST`,
    `请求头：Authorization: Bearer <TOKEN>`,
    '可选请求头：Idempotency-Key（每次投递生成唯一值，重试时复用同一个值）',
    `传图片/文件：请求体选「表单」，添加字段 file（类型选「文件」，值选「快捷指令输入」）`,
    `传文本/链接：请求体选「JSON」，添加字段 text（值选「快捷指令输入」）`,
    `快捷指令设置：开启「在共享表单中显示」，勾选文本、URL、图像与文件`,
  ].join('\n')

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setMessage('已复制配置示例') }
    catch { setMessage('复制失败，请手动选中并复制。') }
  }

  return (
    <div className="upload-examples">
      <h3><Code2 size={17} aria-hidden="true" />PicGo / Typora 配置示例</h3>
      <p className="muted">将示例中的 &lt;TOKEN&gt; 替换为「公开图床上传 (upload:public)」令牌。</p>
      {([
        ['PicGo web-uploader', picgo],
        ['curl', curl],
        ['Typora 自定义上传命令（需 sh、curl 和 jq）', typora],
      ] as const).map(([label, value]) => (
        <div className="code-example" key={label}>
          <div><h4>{label}</h4><button className="button" aria-label={`复制 ${label}`} onClick={() => void copy(value)}>
            <Copy size={15} />复制
          </button></div>
          <pre><code>{value}</code></pre>
        </div>
      ))}
      <h3><Smartphone size={17} aria-hidden="true" />iOS 快捷指令（分享到中转站）</h3>
      <p className="muted">在 Safari 将本页「添加到主屏幕」即可永久全屏使用，配合快捷指令可在微信、相册和浏览器中一键分享到中转站。</p>
      <div className="code-example">
        <div><h4>iOS 快捷指令「获取 URL 内容」参数</h4><button className="button" aria-label="复制 iOS 快捷指令配置"
          onClick={() => void copy(iosShortcutGuide)}><Copy size={15} />复制</button></div>
        <pre><code>{iosShortcutGuide}</code></pre>
      </div>
      {message && <p className="copy-message" role="status">{message}</p>}
    </div>
  )
}
