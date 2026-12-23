import { ChevronsLeft, ChevronsRight, Palette } from 'lucide-react'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import {
  DefaultColorStyle, DefaultStylePanel, DefaultToolbar, PORTRAIT_BREAKPOINT, getColorValue,
  useBreakpoint, useEditor, useRelevantStyles, useValue,
} from 'tldraw'
import type { DefaultToolbarProps, TLUiStylePanelProps } from 'tldraw'
import { CapsuleTooltip } from '../notebooks/editor-capsule'
import { CanvasNavigationContext } from './canvas-navigation'
import { FloatingCanvasPanel } from './floating-canvas-panel'
import { readPanelCollapsed, savePanelCollapsed } from './floating-canvas-panel-position'

const toolNames: Record<string, string> = {
  select: '选择',
  hand: '抓手',
  draw: '画笔',
  eraser: '橡皮',
  arrow: '箭头',
  text: '文本',
  note: '便签',
  asset: '媒体',
  geo: '形状',
  line: '线条',
  frame: '画框',
  highlight: '荧光笔',
  laser: '激光笔',
}

function useShieldCanvasPointer() {
  const editor = useEditor()
  return (event: PointerEvent) => {
    editor.markEventAsHandled(event)
    editor.markEventAsHandled(event.nativeEvent)
  }
}

function placeStylePopover(anchor: HTMLElement, overlay: HTMLElement) {
  const pane = anchor.closest('.editor-pane')
  if (!pane) return
  const bounds = pane.getBoundingClientRect()
  const rect = anchor.getBoundingClientRect()
  const width = overlay.offsetWidth || 160
  const preferred = rect.width - width
  const left = Math.max(bounds.left + 8 - rect.left, Math.min(preferred, bounds.right - 8 - rect.left - width))
  const above = rect.top - bounds.top - 20
  const below = bounds.bottom - rect.bottom - 20
  const openBelow = overlay.scrollHeight + 2 > above && below > above
  overlay.dataset.side = openBelow ? 'bottom' : 'top'
  overlay.style.setProperty('--style-popover-left', `${left}px`)
  overlay.style.setProperty('--style-popover-height', `${Math.max(120, openBelow ? below : above)}px`)
}

function ToolbarStyleTrigger({ open, onOpenChange, shield }: {
  open: boolean
  onOpenChange: (next: boolean) => void
  shield: (event: PointerEvent) => void
}) {
  const editor = useEditor()
  const styles = useRelevantStyles()
  const popoverId = useId()
  const anchorRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const colorStyle = styles?.get(DefaultColorStyle)
  const activeColor = useValue('toolbar style current color', () => {
    const colors = editor.getCurrentTheme().colors[editor.getColorMode()]
    return getColorValue(colors, colorStyle?.type === 'shared' ? colorStyle.value : 'black', 'solid')
  }, [editor, colorStyle])
  const disabled = useValue('toolbar style disabled', () =>
    !styles || editor.isInAny('hand', 'zoom', 'eraser', 'laser'), [editor, styles])
  const isOpen = open && !disabled && Boolean(styles)

  useEffect(() => {
    if (!isOpen) editor.updateInstanceState({ isChangingStyle: false })
  }, [editor, isOpen])

  useEffect(() => {
    if (!isOpen) return
    function onPointerDown(event: globalThis.PointerEvent) {
      if (event.target instanceof Node && !anchorRef.current?.contains(event.target)) {
        onOpenChange(false)
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onOpenChange(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [isOpen, onOpenChange])

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const menu = popoverRef.current
    if (!isOpen || !anchor || !menu) return
    const place = () => placeStylePopover(anchor, menu)
    place()
    const observer = new ResizeObserver(place)
    observer.observe(anchor.closest('.editor-pane') ?? anchor)
    observer.observe(menu)
    return () => observer.disconnect()
  }, [isOpen])

  return (
    <div className="toolbar-style-anchor" ref={anchorRef}
      onPointerDown={shield} onPointerMove={shield} onPointerUp={shield} onPointerCancel={shield}>
      <CapsuleTooltip label="样式（颜色、线型、填充、不透明度、大小）">
        <button type="button" className="toolbar-addon-button"
          aria-label="样式（颜色、线型、填充、不透明度、大小）"
          aria-expanded={isOpen}
          aria-controls={isOpen ? popoverId : undefined}
          disabled={disabled}
          onClick={() => onOpenChange(!isOpen)}>
          <span className="toolbar-style-swatch" aria-hidden="true">
            <span className="toolbar-style-dot"
              data-mixed={colorStyle?.type === 'mixed' ? 'true' : undefined}
              style={{ '--style-color': activeColor } as CSSProperties} />
          </span>
        </button>
      </CapsuleTooltip>
      {isOpen && styles && (
        <div ref={popoverRef} id={popoverId} className="toolbar-style-popover"
          role="group" aria-label="画布样式面板">
          <DefaultStylePanel styles={styles} />
        </div>
      )}
    </div>
  )
}

export function DraggableCanvasToolbar(props: DefaultToolbarProps) {
  const shield = useShieldCanvasPointer()
  const editor = useEditor()
  const { mobile } = useContext(CanvasNavigationContext)
  const breakpoint = useBreakpoint()
  const [collapsed, setCollapsed] = useState(() => readPanelCollapsed('toolbar'))
  const [styleOpen, setStyleOpen] = useState(false)
  const currentToolId = useValue('toolbar active tool', () => editor.getCurrentToolId(), [editor])

  if (mobile) return <DefaultToolbar {...props} />

  // The desktop capsule shrink-wraps its tools, so size the tool count from the canvas breakpoint.
  const minItems = breakpoint >= PORTRAIT_BREAKPOINT.TABLET ? props.maxItems ?? 8 : props.minItems
  const toggleCollapsed = () => {
    const next = !collapsed
    if (next) setStyleOpen(false)
    setCollapsed(next)
    savePanelCollapsed('toolbar', next)
  }

  return (
    <FloatingCanvasPanel name="toolbar" collapsed={collapsed} onCanvasPointer={shield}>
      {collapsed ? (
        <div className="toolbar-collapsed-pill"
          onPointerDown={shield} onPointerMove={shield} onPointerUp={shield} onPointerCancel={shield}>
          <span className="toolbar-collapsed-badge" title="当前绘图工具">
            <Palette size={14} aria-hidden="true" />
            <span>{toolNames[currentToolId] ?? '工具'}</span>
          </span>
          <CapsuleTooltip label="展开绘图工具栏">
            <button type="button" className="toolbar-addon-button" aria-label="展开绘图工具栏"
              aria-expanded={false} onClick={toggleCollapsed}>
              <ChevronsRight size={16} aria-hidden="true" />
            </button>
          </CapsuleTooltip>
        </div>
      ) : (
        <>
          <DefaultToolbar {...props} orientation="horizontal" minItems={minItems} />
          <div className="toolbar-addon-group"
            onPointerDown={shield} onPointerMove={shield} onPointerUp={shield} onPointerCancel={shield}>
            <ToolbarStyleTrigger open={styleOpen} onOpenChange={setStyleOpen} shield={shield} />
            <CapsuleTooltip label="折叠绘图工具栏">
              <button type="button" className="toolbar-addon-button" aria-label="折叠绘图工具栏"
                aria-expanded={true} onClick={toggleCollapsed}>
                <ChevronsLeft size={16} aria-hidden="true" />
              </button>
            </CapsuleTooltip>
          </div>
        </>
      )}
    </FloatingCanvasPanel>
  )
}

export function DraggableStylePanel(props: TLUiStylePanelProps) {
  const { mobile } = useContext(CanvasNavigationContext)
  if (props.isMobile || mobile) return <DefaultStylePanel {...props} />
  // Desktop style panel is integrated into DraggableCanvasToolbar.
  return null
}

export function CompactDesktopStylePanel() {
  return null
}
