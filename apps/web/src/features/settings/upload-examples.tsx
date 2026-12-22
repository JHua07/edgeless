import { Code2, Copy } from 'lucide-react'
import { useState } from 'react'

export function UploadExamples() {
  const [message, setMessage] = useState('')
  const endpoint = `${window.location.origin}/api/v1/upload`
  const picgo = JSON.stringify({
    url: endpoint,
    paramName: 'file',
    jsonPath: 'url',
    customHeader: JSON.stringify({ Authorization: 'Bearer <TOKEN>' }),
  }, null, 2)
  const curl = `curl --fail --silent --show-error -H "Authorization: Bearer <TOKEN>" -F "file=@./image.png" "${endpoint}"`
  const typora = `sh -c 'set -e; for file do curl --fail --silent --show-error -H "Authorization: Bearer <TOKEN>" -F "file=@$file" "${endpoint}" | jq -er ".url"; done' edgeless`

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setMessage('已复制配置示例') }
    catch { setMessage('复制失败，请手动选中并复制。') }
  }

  return (
    <div className="upload-examples">
      <h3><Code2 size={17} aria-hidden="true" />PicGo / Typora 配置示例</h3>
      <p className="muted">将示例中的 &lt;TOKEN&gt; 替换为已保存的图床令牌。</p>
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
      {message && <p className="copy-message" role="status">{message}</p>}
    </div>
  )
}
