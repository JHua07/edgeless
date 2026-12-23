import { Check, Moon, Palette, RotateCcw, Sun } from 'lucide-react'
import { defaultThemeId, useTheme } from '../../lib/theme'

export function ThemeSettings() {
  const { themeId, preset, setTheme, presets } = useTheme()

  return (
    <section className="settings-section theme-settings" aria-labelledby="theme-settings-title">
      <div className="section-heading theme-settings-head">
        <div className="section-icon"><Palette size={19} aria-hidden="true" /></div>
        <div className="theme-settings-heading-text">
          <h2 id="theme-settings-title">外观与主题预设</h2>
          <p className="muted">精选自 getdesign.md 热门设计语言，实时应用至网页端与手机端界面。</p>
        </div>
        {themeId !== defaultThemeId && (
          <button type="button" className="button theme-reset-btn" onClick={() => setTheme(defaultThemeId)}>
            <RotateCcw size={14} aria-hidden="true" />恢复默认
          </button>
        )}
      </div>

      <div className="theme-grid" role="radiogroup" aria-label="选择主题预设">
        {presets.map(item => {
          const active = item.id === themeId
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={active}
              className="theme-card"
              data-active={active ? 'true' : undefined}
              data-mode={item.mode}
              onClick={() => setTheme(item.id)}>
              <div className="theme-preview" aria-hidden="true" style={{ background: item.preview.bg }}>
                <div className="theme-preview-sidebar" style={{ background: item.preview.sidebar }}>
                  <span className="theme-preview-dot" style={{ background: item.preview.accent }} />
                  <span className="theme-preview-bar" style={{ background: item.preview.ink, opacity: 0.24 }} />
                  <span className="theme-preview-bar short" style={{ background: item.preview.ink, opacity: 0.16 }} />
                </div>
                <div className="theme-preview-main">
                  <div className="theme-preview-top">
                    <span className="theme-preview-pill" style={{ background: item.preview.accent }} />
                    <span className="theme-preview-line" style={{ background: item.preview.ink, opacity: 0.18 }} />
                  </div>
                  <div className="theme-preview-cards">
                    <span className="theme-preview-card"
                      style={{ background: item.preview.surface, borderRadius: item.preview.radius }} />
                    <span className="theme-preview-card"
                      style={{ background: item.preview.surface, borderRadius: item.preview.radius }} />
                  </div>
                </div>
                {active && (
                  <span className="theme-active-check">
                    <Check size={12} strokeWidth={3} />
                  </span>
                )}
              </div>

              <div className="theme-card-body">
                <div className="theme-card-title-row">
                  <strong>{item.name}</strong>
                  <span className="theme-mode-pill" data-mode={item.mode}>
                    {item.mode === 'dark' ? <Moon size={11} aria-hidden="true" /> : <Sun size={11} aria-hidden="true" />}
                    {item.mode === 'dark' ? '暗色' : '浅色'}
                  </span>
                </div>
                <p className="theme-card-desc">{item.subtitle}</p>
                <div className="theme-card-foot">
                  <span className="theme-source">{item.inspiration}</span>
                  <span className="theme-swatches" aria-hidden="true">
                    {item.swatches.map((color, idx) => (
                      <span key={idx} className="theme-swatch" style={{ background: color }} />
                    ))}
                  </span>
                </div>
              </div>
            </button>
          )
        })}
      </div>

      <p className="muted theme-footnote">
        当前已启用 <strong>{preset.name}</strong>（仅保存在当前设备，切换即时生效并同步状态栏配色）。
      </p>
    </section>
  )
}
