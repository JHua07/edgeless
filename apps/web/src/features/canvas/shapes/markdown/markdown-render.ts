import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

for (const [name, language] of Object.entries({
  javascript, typescript, python, bash, json, sql, css, xml, yaml, markdown, go, rust, java, c, cpp, diff,
})) hljs.registerLanguage(name, language)

const renderer = new MarkdownIt({
  html: false,
  linkify: true,
  highlight(code, language) {
    return language && hljs.getLanguage(language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : ''
  },
})

renderer.validateLink = value => {
  try {
    return ['https:', 'http:', 'mailto:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}

renderer.renderer.rules.link_open = (tokens, index, options, _env, self) => {
  const link = tokens[index]!
  link.attrSet('target', '_blank')
  link.attrSet('rel', 'noopener noreferrer')
  return self.renderToken(tokens, index, options)
}

const image = renderer.renderer.rules.image!
renderer.renderer.rules.image = (tokens, index, options, env, self) => {
  const token = tokens[index]!
  if (!/^https?:/i.test(String(token.attrGet('src') ?? ''))) return renderer.utils.escapeHtml(token.content)
  token.attrSet('referrerpolicy', 'no-referrer')
  return image(tokens, index, options, env, self)
}

for (const name of ['fence', 'code_block'] as const) {
  const renderBlock = renderer.renderer.rules[name]!
  renderer.renderer.rules[name] = (tokens, index, options, env, self) => {
    const code = renderBlock(tokens, index, options, env, self)
    return env?.copyButtons ? `<div class="markdown-code">${code}<button type="button" data-copy-code>复制</button></div>` : code
  }
}

export function renderMarkdown(content: string, copyButtons = false) {
  return renderer.render(content, { copyButtons })
}
