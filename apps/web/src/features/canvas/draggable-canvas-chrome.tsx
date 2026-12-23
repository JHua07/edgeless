import { DefaultStylePanel, DefaultToolbar, PORTRAIT_BREAKPOINT, useBreakpoint, useEditor, useRelevantStyles } from 'tldraw'
import type { DefaultToolbarProps, TLUiStylePanelProps } from 'tldraw'
import { useContext } from 'react'
import type { PointerEvent } from 'react'
import { FloatingCanvasPanel } from './floating-canvas-panel'
import { CanvasNavigationContext } from './canvas-navigation'

function useShieldCanvasPointer() {
  const editor = useEditor()
  return (event: PointerEvent) => {
    editor.markEventAsHandled(event)
    editor.markEventAsHandled(event.nativeEvent)
  }
}

export function DraggableCanvasToolbar(props: DefaultToolbarProps) {
  const shield = useShieldCanvasPointer()
  const { mobile } = useContext(CanvasNavigationContext)
  const breakpoint = useBreakpoint()
  // The desktop capsule shrink-wraps its tools, so size the tool count from the canvas breakpoint.
  const minItems = breakpoint >= PORTRAIT_BREAKPOINT.TABLET ? props.maxItems ?? 8 : props.minItems
  return !mobile ? <FloatingCanvasPanel name="toolbar" onCanvasPointer={shield}>
    <DefaultToolbar {...props} orientation="horizontal" minItems={minItems} />
  </FloatingCanvasPanel> : <DefaultToolbar {...props} />
}

export function DraggableStylePanel(props: TLUiStylePanelProps) {
  const shield = useShieldCanvasPointer()
  const { mobile } = useContext(CanvasNavigationContext)
  const styles = useRelevantStyles()
  if (props.isMobile || mobile) return <DefaultStylePanel {...props} />
  if (!styles) return null
  return <FloatingCanvasPanel name="style-panel" onCanvasPointer={shield}>
    <DefaultStylePanel {...props} styles={styles} />
  </FloatingCanvasPanel>
}

export function CompactDesktopStylePanel() {
  const { mobile } = useContext(CanvasNavigationContext)
  const breakpoint = useBreakpoint()
  return !mobile && breakpoint < PORTRAIT_BREAKPOINT.TABLET_SM ? <DraggableStylePanel /> : null
}
