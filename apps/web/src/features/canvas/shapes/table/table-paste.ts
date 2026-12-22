import type { EdgelessTableShapeProps } from '@edgeless/shared'

export const maxTableRows = 50
export const maxTableColumns = 20
export const defaultColumnWidth = 128
export const tableHeaderHeight = 38
export const defaultRowHeight = 34
export const clampColumnWidth = (width: number) => Math.min(480, Math.max(64, width))

export function parseTsv(text: string, rowLimit = maxTableRows, columnLimit = maxTableColumns) {
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  let hasField = false
  let truncated = false
  let endedWithRow = false
  const pushCell = () => {
    if (row.length < columnLimit) row.push(value)
    else truncated = true
    value = ''
    hasField = false
  }
  const pushRow = () => {
    pushCell()
    if (rows.length < rowLimit) rows.push(row)
    else truncated = true
    row = []
  }

  for (let i = 0; i < text.length; i++) {
    if (rows.length === rowLimit) { truncated = true; break }
    let character = text[i]
    if (character === '\r') {
      if (text[i + 1] === '\n') i++
      character = '\n'
    }
    endedWithRow = false
    if (quoted && character === '"') {
      if (text[i + 1] === '"') { value += '"'; i++ }
      else quoted = false
    } else if (!quoted && character === '\n') {
      pushRow()
      endedWithRow = true
    } else if (!quoted && character === '\t') {
      pushCell()
    } else if (!hasField && character === '"') {
      quoted = true
      hasField = true
    } else {
      if (row.length < columnLimit) value += character
      hasField = true
    }
  }
  if (!endedWithRow && rows.length < rowLimit) pushRow()
  return { rows, truncated }
}

export function pasteTableCells(
  table: EdgelessTableShapeProps, text: string, rowIndex: number, columnIndex: number, createColumnId: () => string,
) {
  const parsed = parseTsv(text, maxTableRows - rowIndex, maxTableColumns - columnIndex)
  const maxExistingCols = Math.max(table.columns.length, ...table.rows.map(row => row.length))
  const desiredColumns = Math.max(maxExistingCols, ...parsed.rows.map(row => columnIndex + row.length))
  const columnCount = Math.min(maxTableColumns, desiredColumns)
  const columns = table.columns.slice(0, columnCount)
  while (columns.length < columnCount) columns.push({ id: createColumnId(), width: defaultColumnWidth })
  const desiredRows = Math.max(table.rows.length, rowIndex + parsed.rows.length)
  const rowCount = Math.min(maxTableRows, desiredRows)
  const rows = Array.from({ length: rowCount }, (_, r) => Array.from({ length: columnCount }, (_, c) =>
    parsed.rows[r - rowIndex]?.[c - columnIndex] ?? table.rows[r]?.[c] ?? '',
  ))
  return { columns, rows, truncated: parsed.truncated || desiredColumns > columnCount || desiredRows > rowCount }
}

export function tableMarkdown({ title, columns, rows }: EdgelessTableShapeProps) {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\|`*_~[\]]/g, '\\$&').replace(/\r\n|\r|\n/g, '<br>')
  const lines = rows.map(row => '| ' + columns.map((_, index) => escape(row[index] ?? '')).join(' | ') + ' |')
  if (lines.length) lines.splice(1, 0, '| ' + columns.map(() => '---').join(' | ') + ' |')
  const heading = title.trim() && '### ' + escape(title.trim().replace(/\s+/g, ' '))
  return [heading, lines.join('\n')].filter(Boolean).join('\n\n')
}
