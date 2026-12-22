import { expect, it } from 'vitest'
import { renderMarkdown } from './markdown-render'

it('转义原始 HTML，阻止危险链接和图片协议', () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert%281%29)\n\n![image](data:image/svg+xml;base64,AAAA)')
  expect(html).toContain('&lt;script&gt;')
  expect(html).toContain('&lt;img')
  expect(html).not.toMatch(/<script|<img|href="javascript:|src="data:/i)
})

it('仅为 HTTP、HTTPS 和邮件链接生成安全外链', () => {
  const html = renderMarkdown('[网页](https://site.invalid) http://site.invalid [邮件](mailto:info@site.invalid) [文件](ftp://site.invalid)')
  expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(3)
  expect(html).toContain('href="mailto:info@site.invalid"')
  expect(html).not.toContain('href="ftp:')
})

it('高亮 JavaScript 和 Python，并为每个预览代码块提供复制按钮', () => {
  const source = '```js\nconst total = 42;\n```\n\n```python\ndef example():\n    return 42\n```\n\n    <img>'
  const preview = renderMarkdown(source, true)
  expect(preview).toContain('<span class="hljs-keyword">const</span>')
  expect(preview).toContain('<span class="hljs-keyword">def</span>')
  expect(preview).toContain('&lt;img&gt;')
  expect(preview.match(/data-copy-code/g)).toHaveLength(3)
  expect(renderMarkdown(source)).not.toContain('data-copy-code')
})
