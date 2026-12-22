import { EDGELESS_TABLE_SHAPE_TYPE } from '@edgeless/shared'
import type { EdgelessTableShapeProps } from '@edgeless/shared'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { BaseBoxShapeUtil, HTMLContainer, resizeBox, T, useEditor, useIsEditing, useToasts, useValue } from 'tldraw'
import type { TLResizeInfo, TLShape } from 'tldraw'
import { endCardEditing, startCardEditing, stopCanvasEvent, SvgLabel } from '../shape-content'
import {
  clampColumnWidth, defaultColumnWidth, defaultRowHeight, maxTableColumns, maxTableRows, pasteTableCells, tableHeaderHeight,
} from './table-paste'

declare module 'tldraw' {
  interface TLGlobalShapePropsMap {
    [EDGELESS_TABLE_SHAPE_TYPE]: EdgelessTableShapeProps
  }
}

type TableShape = Extract<TLShape, { type: typeof EDGELESS_TABLE_SHAPE_TYPE }>
export const tableSize = { w: defaultColumnWidth * 3, h: tableHeaderHeight + defaultRowHeight * 3 }
const getWidth = (columns: EdgelessTableShapeProps['columns']) => columns.reduce((sum, column) => sum + column.width, 0)
const getRowHeight = (props: EdgelessTableShapeProps) => (props.h - tableHeaderHeight) / Math.max(1, props.rows.length)

function wrapCellText(text: string, width: number, measure: (line: string) => number) {
  return text.split(/\r\n?|\n/).flatMap(line => {
    const lines: string[] = []
    let current = ''
    for (const char of line) {
      if (current && measure(current + char) > width) {
        lines.push(current)
        current = ''
      }
      current += char
    }
    lines.push(current)
    return lines
  })
}

export class EdgelessTableShapeUtil extends BaseBoxShapeUtil<TableShape> {
  static override type = EDGELESS_TABLE_SHAPE_TYPE
  static override props = {
    w: T.nonZeroNumber, h: T.nonZeroNumber, title: T.string,
    columns: T.arrayOf(T.object({ id: T.string, width: T.number.check(width => {
      if (width < 40 || width > 1000) throw new Error('Column width must be between 40 and 1000')
    }) })).nonEmpty().check(columns => {
      if (columns.length > maxTableColumns) throw new Error('Too many table columns')
    }),
    rows: T.arrayOf(T.arrayOf(T.string)).nonEmpty().check(rows => {
      if (rows.length > maxTableRows) throw new Error('Too many table rows')
    }),
  } satisfies { [K in keyof EdgelessTableShapeProps]: T.Validator<EdgelessTableShapeProps[K]> }

  getDefaultProps(): EdgelessTableShapeProps {
    return {
      ...tableSize, title: '表格',
      columns: Array.from({ length: 3 }, (_, index) => ({ id: `column-${index + 1}`, width: defaultColumnWidth })),
      rows: Array.from({ length: 3 }, () => ['', '', '']),
    }
  }

  override canEdit() { return true }
  override canResize() { return true }

  override onResize(shape: TableShape, info: TLResizeInfo<TableShape>) {
    const count = shape.props.columns.length
    const box = resizeBox(shape, info, {
      minWidth: Math.max(1, count) * 64, maxWidth: Math.max(1, count) * 480,
      minHeight: tableHeaderHeight + 30 * shape.props.rows.length,
    })
    const totalWidth = getWidth(shape.props.columns)
    const limit = box.props.w < totalWidth ? 64 : 480
    const remaining = count * limit - totalWidth
    const fraction = remaining ? (box.props.w - totalWidth) / remaining : 0
    const columns = shape.props.columns.map(column => ({ ...column, width: column.width + (limit - column.width) * fraction }))
    return { ...box, props: { ...box.props, columns } }
  }

  component(shape: TableShape) { return <TableCard shape={shape} /> }

  getIndicatorPath({ props: { w, h } }: TableShape) {
    const path = new Path2D()
    path.roundRect(0, 0, w, h, 7)
    return path
  }

  override toSvg({ props }: TableShape) {
    const { w, h, title, columns, rows } = props
    const rowHeight = getRowHeight(props)
    const context = document.createElement('canvas').getContext('2d')
    let offset = 0
    const starts = columns.map(column => {
      const x = offset
      offset += column.width
      return x
    })
    return <g>
      <rect x={0.5} y={0.5} width={w - 1} height={h - 1} rx={7} fill="#fff" stroke="#d9e0e7" />
      <SvgLabel x={10} y={24} width={w - 20} text={title} bold />
      {rows.map((row, r) => columns.map((column, c) => {
        const x = starts[c]!
        const y = tableHeaderHeight + r * rowHeight
        const fontWeight = r === 0 ? 650 : 400
        if (context) context.font = `${fontWeight} 13px system-ui, sans-serif`
        const lines = wrapCellText(row[c] ?? '', column.width - 14,
          line => context?.measureText(line).width ?? Array.from(line).length * 13)
        return <g key={`${r}-${column.id}`}>
          <rect x={x} y={y} width={column.width} height={rowHeight} fill={r === 0 ? '#eef3f7' : '#fff'} stroke="#d9e0e7" />
          <svg x={x + 7} y={y + 2} width={column.width - 14} height={Math.max(0, rowHeight - 4)} overflow="hidden">
            <text fontFamily="system-ui, sans-serif" fontSize={13} fontWeight={fontWeight} fill="#202b35" style={{ whiteSpace: 'pre' }}>
              {lines.map((line, index) => <tspan key={index} x={0} y={12 + index * 14}>{line}</tspan>)}
            </text>
          </svg>
        </g>
      }))}
    </g>
  }
}

function TableCard({ shape }: { shape: TableShape }) {
  const editor = useEditor()
  const { addToast } = useToasts()
  const editing = useIsEditing(shape.id)
  const readonly = useValue('table readonly', () => editor.getIsReadonly(), [editor])
  const [active, setActive] = useState({ row: 0, column: 0 })
  const grid = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointerId: number; handle: HTMLButtonElement; start: number; width: number }>(null)
  const { props } = shape
  const { w, h, title, rows, columns } = props
  const rowHeight = getRowHeight(props)

  const finishResize = useCallback((pointerId?: number) => {
    const resize = drag.current
    if (!resize || (pointerId !== undefined && pointerId !== resize.pointerId)) return
    drag.current = null
    if (resize.handle.hasPointerCapture(resize.pointerId)) resize.handle.releasePointerCapture(resize.pointerId)
    if (!editor.isDisposed) editor.markHistoryStoppingPoint('finish resizing table column')
  }, [editor])

  useEffect(() => {
    if (!editing || readonly || shape.isLocked) return
    const stopPointer = (event: globalThis.PointerEvent) => finishResize(event.pointerId)
    const blur = () => finishResize()
    window.addEventListener('pointerup', stopPointer, true)
    window.addEventListener('pointercancel', stopPointer, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('pointerup', stopPointer, true)
      window.removeEventListener('pointercancel', stopPointer, true)
      window.removeEventListener('blur', blur)
      finishResize()
    }
  }, [editing, finishResize, readonly, shape.isLocked])

  function update(patch: Partial<EdgelessTableShapeProps>) {
    editor.updateShape({ id: shape.id, type: shape.type, props: patch })
  }

  function updateGrid(nextRows: string[][], nextColumns = columns) {
    update({ rows: nextRows, columns: nextColumns, w: getWidth(nextColumns), h: tableHeaderHeight + rowHeight * nextRows.length })
  }

  function changeRows(add: boolean) {
    if (add ? rows.length >= maxTableRows : rows.length <= 1) return
    finishResize()
    editor.markHistoryStoppingPoint('change table rows')
    updateGrid(add ? [...rows, columns.map(() => '')] : rows.filter((_, r) => r !== active.row))
    editor.markHistoryStoppingPoint('finish changing table rows')
    if (!add) setActive(current => ({ ...current, row: Math.min(current.row, rows.length - 2) }))
  }

  function changeColumns(add: boolean) {
    if (add ? columns.length >= maxTableColumns : columns.length <= 1) return
    finishResize()
    editor.markHistoryStoppingPoint('change table columns')
    const nextColumns = add ? [...columns, { id: crypto.randomUUID(), width: defaultColumnWidth }]
      : columns.filter((_, c) => c !== active.column)
    updateGrid(rows.map(row => add ? [...row, ''] : row.filter((_, c) => c !== active.column)), nextColumns)
    editor.markHistoryStoppingPoint('finish changing table columns')
    if (!add) setActive(current => ({ ...current, column: Math.min(current.column, columns.length - 2) }))
  }

  function navigate(event: KeyboardEvent<HTMLTextAreaElement>, row: number, column: number) {
    if (event.nativeEvent.isComposing || !['Tab', 'Enter'].includes(event.key) || (event.key === 'Enter' && event.shiftKey)) return
    event.preventDefault()
    const total = rows.length * columns.length
    const next = event.key === 'Tab'
      ? (row * columns.length + column + (event.shiftKey ? total - 1 : 1)) % total
      : ((row + 1) % rows.length) * columns.length + column
    grid.current?.querySelector<HTMLTextAreaElement>(`[data-cell="${next}"]`)?.focus()
  }

  function localX(event: PointerEvent) {
    return editor.getPointInShapeSpace(shape, editor.screenToPage({ x: event.clientX, y: event.clientY })).x
  }

  function resizeColumn(index: number, width: number) {
    const nextColumns = columns.map((column, c) => c === index ? { ...column, width: clampColumnWidth(width) } : column)
    update({ columns: nextColumns, w: getWidth(nextColumns) })
  }

  return <HTMLContainer className="canvas-table" style={{ width: w, height: h }}>
    <div className="table-surface" ref={grid} data-editing={editing}
      onPointerDown={editing ? stopCanvasEvent : undefined}
      onPaste={editing ? stopCanvasEvent : undefined} onWheel={editing ? stopCanvasEvent : undefined}
      onKeyUp={editing ? stopCanvasEvent : undefined}
      onKeyDown={editing ? event => {
        event.stopPropagation()
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) endCardEditing(editor)
      } : undefined}>
      {editing && <div className="table-tools">
        <button className="canvas-card-action" disabled={rows.length >= maxTableRows} onClick={() => changeRows(true)}>添加行</button>
        <button className="canvas-card-action" disabled={rows.length <= 1} onClick={() => changeRows(false)}>删除当前行</button>
        <button className="canvas-card-action" disabled={columns.length >= maxTableColumns} onClick={() => changeColumns(true)}>添加列</button>
        <button className="canvas-card-action" disabled={columns.length <= 1} onClick={() => changeColumns(false)}>删除当前列</button>
      </div>}
      <header className="canvas-card-header">
        {editing ? <input autoFocus aria-label="表格标题" value={title} onChange={event => update({ title: event.target.value })} />
          : <strong title={title}>{title || '表格'}</strong>}
        <button type="button" className="canvas-card-action" disabled={readonly || shape.isLocked}
          onPointerDown={stopCanvasEvent} onKeyDown={editing ? undefined : stopCanvasEvent}
          onClick={() => editing ? endCardEditing(editor) : startCardEditing(editor, shape.id)}>{editing ? '完成' : '编辑'}</button>
      </header>
      <div className="table-grid" style={{ gridTemplateColumns: columns.map(column => `${column.width}px`).join(' '), gridAutoRows: rowHeight }}>
        {rows.map((row, r) => columns.map((column, c) => <div className="table-cell" data-header={r === 0}
          key={`${r}-${column.id}`}>
          {editing ? <textarea rows={1} aria-label={`第 ${r + 1} 行第 ${c + 1} 列`} data-cell={r * columns.length + c}
            value={row[c] ?? ''} onFocus={() => setActive({ row: r, column: c })} onKeyDown={event => navigate(event, r, c)}
            onChange={event => update({ rows: rows.map((values, index) => index === r
              ? Array.from({ length: Math.max(columns.length, values.length) },
                (_, i) => i === c ? event.target.value : values[i] ?? '')
              : values) })}
            onPaste={event => {
              const text = event.clipboardData.getData('text/plain')
              if (!/[\t\r\n]/.test(text)) return
              event.preventDefault()
              const result = pasteTableCells(props, text, r, c, () => crypto.randomUUID())
              editor.markHistoryStoppingPoint('paste table cells')
              updateGrid(result.rows, result.columns)
              editor.markHistoryStoppingPoint('finish pasting table cells')
              if (result.truncated) addToast({ title: '表格最多 50 行 × 20 列，超出部分已截断。', severity: 'warning' })
            }} /> : <span title={row[c]}>{row[c]}</span>}
          {editing && r === 0 && <button type="button" className="table-divider" aria-label={`调整第 ${c + 1} 列宽度`}
            disabled={readonly || shape.isLocked}
            onPointerDown={event => {
              if (event.button !== 0 || drag.current) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = { pointerId: event.pointerId, handle: event.currentTarget, start: localX(event), width: column.width }
              editor.markHistoryStoppingPoint('resize table column')
            }} onPointerMove={event => {
              if (drag.current?.pointerId === event.pointerId) resizeColumn(c, drag.current.width + localX(event) - drag.current.start)
            }} onLostPointerCapture={event => finishResize(event.pointerId)} onBlur={() => finishResize()} onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
              event.preventDefault()
              finishResize()
              editor.markHistoryStoppingPoint('resize table column')
              resizeColumn(c, column.width + (event.key === 'ArrowRight' ? 8 : -8))
              editor.markHistoryStoppingPoint('finish resizing table column')
            }} />}
        </div>))}
      </div>
    </div>
  </HTMLContainer>
}
