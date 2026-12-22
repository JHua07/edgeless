import type { EdgelessTableShapeProps } from '@edgeless/shared'
import { expect, it } from 'vitest'
import { parseTsv, pasteTableCells, tableMarkdown } from './table-paste'

const table: EdgelessTableShapeProps = {
  w: 128, h: 72, title: ' 笔记 ', columns: [{ id: 'one', width: 128 }], rows: [['原值']],
}

it('解析 TSV 中的引号、转义引号、换行和末尾空白列', () => {
  expect(parseTsv('"A\tB"\t"x""y"\r\n"第一行\r\n第二行"\t\r\n')).toEqual({
    rows: [['A\tB', 'x"y'], ['第一行\n第二行', '']], truncated: false,
  })
  expect(parseTsv('a\r\nb\r\nc')).toEqual({ rows: [['a'], ['b'], ['c']], truncated: false })
})

it('从选中的单元格向右、向下扩展并保留其他单元格', () => {
  let id = 1
  const twoRows = { ...table, rows: [['原值'], ['替换']] }
  expect(pasteTableCells(twoRows, '甲\t乙\n丙\t丁', 1, 0, () => 'col-' + ++id)).toEqual({
    columns: [...table.columns, { id: 'col-2', width: 128 }],
    rows: [['原值', ''], ['甲', '乙'], ['丙', '丁']], truncated: false,
  })
  expect(twoRows.rows).toEqual([['原值'], ['替换']])
})

it('在 50 行 × 20 列边界截断数据并保留现有单元格', () => {
  let id = 1
  const tsv = Array(51).fill(Array(21).fill('值').join('\t')).join('\n')
  const result = pasteTableCells(table, tsv, 0, 0, () => 'col-' + ++id)
  expect(result).toMatchObject({ truncated: true })
  expect(result.rows).toHaveLength(50)
  expect(result.columns).toHaveLength(20)
  expect(result.rows[49]).toEqual(Array(20).fill('值'))
  const nearEnd = pasteTableCells({ ...table, rows: result.rows, columns: result.columns },
    '最后\t超出\n超出', 49, 19, () => 'unused')
  expect(nearEnd.truncated).toBe(true)
  expect(nearEnd.rows[49]?.[19]).toBe('最后')
  expect(nearEnd.rows[49]?.[18]).toBe('值')
  expect(parseTsv(Array(50).fill(Array(20).fill('a').join('\t')).join('\n') + '\n').truncated).toBe(false)
})

it('粘贴时补齐旧表格的参差行，保留未被覆盖的额外列并报告超限', () => {
  const jagged = { ...table, rows: [['a', 'extra'], ['b']] }
  expect(pasteTableCells(jagged, '新值', 1, 0, () => 'two')).toEqual({
    columns: [...table.columns, { id: 'two', width: 128 }],
    rows: [['a', 'extra'], ['新值', '']],
    truncated: false,
  })
  const oversized = { ...jagged, rows: [[...Array(20).fill('保留'), '超限'], ['b']] }
  let nextId = 1
  const result = pasteTableCells(oversized, '新值', 1, 0, () => `col-${++nextId}`)
  expect(result.truncated).toBe(true)
  expect(result.columns).toHaveLength(20)
  expect(result.rows[0]).toEqual(Array(20).fill('保留'))
})

it('导出带标题和表头的 Markdown，保留竖线、空单元格和多行内容', () => {
  expect(tableMarkdown({
    ...table, columns: [...table.columns, { id: 'two', width: 128 }],
    rows: [['a|b', ''], ['行一\n行二', '<样例>']],
  })).toBe('### 笔记\n\n| a\\|b |  |\n| --- | --- |\n| 行一<br>行二 | &lt;样例&gt; |')
})
