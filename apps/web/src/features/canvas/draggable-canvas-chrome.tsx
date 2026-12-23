import { ChevronsLeft, ChevronsRight, Palette, SlidersHorizontal } from 'lucide-react'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent, ReactNode } from 'react'
import {
  DefaultColorStyle, DefaultDashStyle, DefaultFillStyle, DefaultFontStyle,
  DefaultHorizontalAlignStyle, DefaultSizeStyle, DefaultStylePanel, DefaultTextAlignStyle,
  DefaultToolbar, GeoShapeGeoStyle, LineShapeSplineStyle, PORTRAIT_BREAKPOINT,
  StylePanelArrowKindPicker, StylePanelArrowheadPicker, StylePanelColorPicker,
  StylePanelDashPicker, StylePanelFillPicker, StylePanelFontPicker, StylePanelGeoShapePicker,
  StylePanelLabelAlignPicker, StylePanelOpacityPicker, StylePanelSection, StylePanelSizePicker,
  StylePanelSplinePicker, StylePanelTextAlignPicker, TldrawUiButtonIcon,
  getColorValue, useBreakpoint, useEditor, useRelevantStyles, useValue,
} from 'tldraw'
import type { DefaultToolbarProps, TLUiIconType, TLUiStylePanelProps } from 'tldraw'
import { CapsuleTooltip } from '../notebooks/editor-capsule'
import { CanvasNavigationContext } from './canvas-navigation'
import { FloatingCanvasPanel } from './floating-canvas-panel'
import { readPanelCollapsed, savePanelCollapsed } from './floating-canvas-panel-position'
import { collectOverlayObstacles, PANEL_LAYOUT_EVENT, resolveOverlayPlacement } from './floating-panel-collision'

type StyleMenuKey = 'color' | 'opacity' | 'fill' | 'dash' | 'size' | 'text' | 'shape'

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

const fillIcons: Record<string, TLUiIconType> = {
  none: 'fill-none',
  semi: 'fill-semi',
  solid: 'fill-solid',
  pattern: 'fill-pattern',
  'lined-fill': 'fill-lined-fill',
  fill: 'fill-fill',
}

const dashIcons: Record<string, TLUiIconType> = {
  draw: 'dash-draw',
  dashed: 'dash-dashed',
  dotted: 'dash-dotted',
  solid: 'dash-solid',
}

const sizeIcons: Record<string, TLUiIconType> = {
  s: 'size-small',
  m: 'size-medium',
  l: 'size-large',
  xl: 'size-extra-large',
}

const fontIcons: Record<string, TLUiIconType> = {
  draw: 'font-draw',
  sans: 'font-sans',
  serif: 'font-serif',
  mono: 'font-mono',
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
  const width = overlay.offsetWidth || 168
  const height = Math.max(overlay.offsetHeight, overlay.scrollHeight) || 56
  const placement = resolveOverlayPlacement({
    anchor: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    overlay: { width, height },
    bounds: { x: bounds.left, y: bounds.top, width: bounds.width, height: bounds.height },
    obstacles: collectOverlayObstacles(anchor, overlay),
    preferredSide: 'top',
    align: 'center',
    offset: 10,
  })
  overlay.dataset.side = placement.side
  overlay.style.setProperty('--style-popover-left', `${placement.left}px`)
  overlay.style.setProperty('--style-popover-height', `${Math.max(72, placement.maxHeight)}px`)
}

function SplitStyleItem({ label, open, onToggle, onClose, shield, icon, popoverClassName, children }: {
  label: string
  open: boolean
  onToggle: () => void
  onClose: () => void
  shield: (event: PointerEvent) => void
  icon: ReactNode
  popoverClassName?: string
  children: ReactNode
}) {
  const popoverId = useId()
  const anchorRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: globalThis.PointerEvent) {
      const target = event.target
      if (!(target instanceof Element)) return
      if (anchorRef.current?.contains(target)) return
      // Keep nested tldraw Radix dropdowns (e.g. extra fills, geo shapes, arrowheads) interactive.
      if (target.closest('[data-radix-popper-content-wrapper], .tlui-popover__content, .tlui-menu')) return
      onClose()
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, onClose])

  useLayoutEffect(() => {
    const anchor = anchorRef.current
    const menu = popoverRef.current
    if (!open || !anchor || !menu) return
    const place = () => placeStylePopover(anchor, menu)
    place()
    const observer = new ResizeObserver(place)
    const pane = anchor.closest('.editor-pane')
    observer.observe(pane ?? anchor)
    observer.observe(menu)
    pane?.addEventListener(PANEL_LAYOUT_EVENT, place)
    return () => {
      observer.disconnect()
      pane?.removeEventListener(PANEL_LAYOUT_EVENT, place)
    }
  }, [open])

  return (
    <div className="toolbar-style-anchor" ref={anchorRef}
      onPointerDown={shield} onPointerMove={shield} onPointerUp={shield} onPointerCancel={shield}>
      <CapsuleTooltip label={label}>
        <button type="button" className="toolbar-addon-button"
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={onToggle}>
          {icon}
        </button>
      </CapsuleTooltip>
      {open && (
        <div ref={popoverRef} id={popoverId}
          className={popoverClassName ? `toolbar-style-popover ${popoverClassName}` : 'toolbar-style-popover'}
          role="group" aria-label={label}>
          {children}
        </div>
      )}
    </div>
  )
}

function ToolbarSplitStyleControls({ activeMenu, onMenuChange, shield }: {
  activeMenu: StyleMenuKey | null
  onMenuChange: (next: StyleMenuKey | null) => void
  shield: (event: PointerEvent) => void
}) {
  const editor = useEditor()
  const styles = useRelevantStyles()
  const opacity = useValue('toolbar split opacity', () => editor.getSharedOpacity(), [editor])
  const disabled = useValue('toolbar split style disabled', () =>
    !styles || editor.isInAny('hand', 'zoom', 'eraser', 'laser'), [editor, styles])

  const colorStyle = styles?.get(DefaultColorStyle)
  const fillStyle = styles?.get(DefaultFillStyle)
  const dashStyle = styles?.get(DefaultDashStyle)
  const sizeStyle = styles?.get(DefaultSizeStyle)
  const fontStyle = styles?.get(DefaultFontStyle)
  const textAlignStyle = styles?.get(DefaultTextAlignStyle)
  const horizontalAlignStyle = styles?.get(DefaultHorizontalAlignStyle)
  const geoStyle = styles?.get(GeoShapeGeoStyle)
  const splineStyle = styles?.get(LineShapeSplineStyle)

  const hasArrowStyle = Boolean(styles && Array.from(styles.keys()).some(prop =>
    prop.id === 'tldraw:arrowheadStart' || prop.id === 'tldraw:arrowheadEnd' || prop.id === 'tldraw:arrowKind',
  ))
  const hasTextStyle = fontStyle !== undefined || textAlignStyle !== undefined || horizontalAlignStyle !== undefined
  const hasShapeStyle = geoStyle !== undefined || splineStyle !== undefined || hasArrowStyle

  const activeColor = useValue('toolbar style current color', () => {
    const colors = editor.getCurrentTheme().colors[editor.getColorMode()]
    return getColorValue(colors, colorStyle?.type === 'shared' ? colorStyle.value : 'black', 'solid')
  }, [editor, colorStyle])

  useEffect(() => {
    if (!activeMenu || disabled) editor.updateInstanceState({ isChangingStyle: false })
  }, [editor, activeMenu, disabled])

  if (disabled || !styles) return null

  const toggle = (key: StyleMenuKey) => onMenuChange(activeMenu === key ? null : key)
  const close = () => onMenuChange(null)

  const opacityValue = opacity?.type === 'shared' ? opacity.value : 1
  const opacityLabel = opacity?.type === 'mixed' ? '不透明度（混合）' : `不透明度：${Math.round(opacityValue * 100)}%`
  const fillIcon: TLUiIconType = fillStyle?.type === 'shared' ? (fillIcons[fillStyle.value] ?? 'fill-none') : 'mixed'
  const dashIcon: TLUiIconType = dashStyle?.type === 'shared' ? (dashIcons[dashStyle.value] ?? 'dash-draw') : 'mixed'
  const sizeIcon: TLUiIconType = sizeStyle?.type === 'shared' ? (sizeIcons[sizeStyle.value] ?? 'size-medium') : 'mixed'
  const fontIcon: TLUiIconType = fontStyle?.type === 'shared' ? (fontIcons[fontStyle.value] ?? 'font-draw') : 'font-sans'

  const anyVisible = colorStyle !== undefined || opacity !== undefined || fillStyle !== undefined
    || dashStyle !== undefined || sizeStyle !== undefined || hasTextStyle || hasShapeStyle
  if (!anyVisible) return null

  return (
    <div className="toolbar-split-styles" role="group" aria-label="画布样式">
      {colorStyle !== undefined && (
        <SplitStyleItem label="颜色" open={activeMenu === 'color'} onToggle={() => toggle('color')} onClose={close}
          shield={shield} popoverClassName="toolbar-style-popover-compact"
          icon={
            <span className="toolbar-style-swatch" aria-hidden="true">
              <span className="toolbar-style-dot"
                data-mixed={colorStyle.type === 'mixed' ? 'true' : undefined}
                style={{ '--style-color': activeColor } as CSSProperties} />
            </span>
          }>
          <DefaultStylePanel styles={styles}>
            <StylePanelSection><StylePanelColorPicker /></StylePanelSection>
          </DefaultStylePanel>
        </SplitStyleItem>
      )}
      {opacity !== undefined && (
        <SplitStyleItem label={opacityLabel} open={activeMenu === 'opacity'} onToggle={() => toggle('opacity')} onClose={close}
          shield={shield} popoverClassName="toolbar-style-popover-slider"
          icon={
            <span className="toolbar-opacity-icon" aria-hidden="true">
              <span className="toolbar-opacity-fill" style={{ opacity: opacity.type === 'mixed' ? 0.55 : opacityValue }} />
            </span>
          }>
          <DefaultStylePanel styles={styles}>
            <StylePanelSection><StylePanelOpacityPicker /></StylePanelSection>
          </DefaultStylePanel>
        </SplitStyleItem>
      )}
      {fillStyle !== undefined && (
        <SplitStyleItem label="填充" open={activeMenu === 'fill'} onToggle={() => toggle('fill')} onClose={close}
          shield={shield} popoverClassName="toolbar-style-popover-compact"
          icon={<TldrawUiButtonIcon icon={fillIcon} small />}>
          <DefaultStylePanel styles={styles}>
            <StylePanelSection><StylePanelFillPicker /></StylePanelSection>
          </DefaultStylePanel>
        </SplitStyleItem>
      )}
      {dashStyle !== undefined && (
        <SplitStyleItem label="线型" open={activeMenu === 'dash'} onToggle={() => toggle('dash')} onClose={close}
          shield={shield} popoverClassName="toolbar-style-popover-compact"
          icon={<TldrawUiButtonIcon icon={dashIcon} small />}>
          <DefaultStylePanel styles={styles}>
            <StylePanelSection><StylePanelDashPicker /></StylePanelSection>
          </DefaultStylePanel>
        </SplitStyleItem>
      )}
      {sizeStyle !== undefined && (
        <SplitStyleItem label="大小" open={activeMenu === 'size'} onToggle={() => toggle('size')} onClose={close}
          shield={shield} popoverClassName="toolbar-style-popover-compact"
          icon={<TldrawUiButtonIcon icon={sizeIcon} small />}>
          <DefaultStylePanel styles={styles}>
            <StylePanelSection><StylePanelSizePicker /></StylePanelSection>
          </DefaultStylePanel>
        </SplitStyleItem>
      )}
      {hasTextStyle && (
        <SplitStyleItem label="字体与对齐" open={activeMenu === 'text'} onToggle={() => toggle('text')} onClose={close}
          shield={shield} popoverClassName="toolbar-style-popover-compact"
          icon={<TldrawUiButtonIcon icon={fontIcon} small />}>
          <DefaultStylePanel styles={styles}>
            <StylePanelSection>
              <StylePanelFontPicker />
              <StylePanelTextAlignPicker />
              <StylePanelLabelAlignPicker />
            </StylePanelSection>
          </DefaultStylePanel>
        </SplitStyleItem>
      )}
      {hasShapeStyle && (
        <SplitStyleItem label="形状与线条样式" open={activeMenu === 'shape'} onToggle={() => toggle('shape')} onClose={close}
          shield={shield} popoverClassName="toolbar-style-popover-compact"
          icon={<SlidersHorizontal size={15} aria-hidden="true" />}>
          <DefaultStylePanel styles={styles}>
            <StylePanelSection>
              <StylePanelGeoShapePicker />
              <StylePanelArrowKindPicker />
              <StylePanelArrowheadPicker />
              <StylePanelSplinePicker />
            </StylePanelSection>
          </DefaultStylePanel>
        </SplitStyleItem>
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
  const [activeStyleMenu, setActiveStyleMenu] = useState<StyleMenuKey | null>(null)
  const currentToolId = useValue('toolbar active tool', () => editor.getCurrentToolId(), [editor])

  if (mobile) return <DefaultToolbar {...props} />

  // The desktop capsule shrink-wraps its tools, so size the tool count from the canvas breakpoint.
  const minItems = breakpoint >= PORTRAIT_BREAKPOINT.TABLET ? props.maxItems ?? 8 : props.minItems
  const toggleCollapsed = () => {
    const next = !collapsed
    if (next) setActiveStyleMenu(null)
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
            <ToolbarSplitStyleControls activeMenu={activeStyleMenu} onMenuChange={setActiveStyleMenu} shield={shield} />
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
  // Desktop style controls are split directly into DraggableCanvasToolbar.
  return null
}

export function CompactDesktopStylePanel() {
  return null
}
