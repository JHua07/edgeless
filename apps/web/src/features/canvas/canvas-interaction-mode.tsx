import { useLayoutEffect } from 'react'
import { DefaultPageMenu, useEditor, useValue } from 'tldraw'

export function CanvasInteractionMode({ readOnly }: { readOnly: boolean }) {
  const editor = useEditor()
  useLayoutEffect(() => {
    if (readOnly) {
      editor.complete()
      editor.selectNone()
    }
    editor.updateInstanceState({ isReadonly: readOnly })
    editor.setCurrentTool(readOnly ? 'hand' : 'select')
    if (!readOnly) return

    // tldraw can switch to select on Escape or a right-click even in readonly mode.
    const keepHandTool = () => {
      if (editor.getCurrentToolId() === 'hand') return
      editor.selectNone()
      editor.setCurrentTool('hand')
    }
    editor.on('event', keepHandTool)
    return () => { editor.off('event', keepHandTool) }
  }, [editor, readOnly])
  return null
}

export function ReadonlyPageMenu() {
  const editor = useEditor()
  const pageCount = useValue('page count', () => editor.getPages().length, [editor])
  return pageCount > 1 ? <DefaultPageMenu /> : null
}
