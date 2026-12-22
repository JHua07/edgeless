import { expect, it } from 'vitest'
import { defaultPdfRange, pdfRangeError } from './pdf-range'

it('默认选择前 15 页或全文较短的页数', () => {
  expect(defaultPdfRange(24)).toEqual({ startPage: 1, endPage: 15 })
  expect(defaultPdfRange(7)).toEqual({ startPage: 1, endPage: 7 })
})

it('拒绝越界、倒序和非整数页码', () => {
  for (const [start, end] of [[0, 1], [4, 3], [1, 21], [1.2, 3], [1, NaN]] as const) {
    expect(pdfRangeError(start, end, 20)).toBeTruthy()
  }
  expect(pdfRangeError(20, 20, 20)).toBeUndefined()
})

it('单批最多 30 页，支持从中间页开始', () => {
  expect(pdfRangeError(10, 39, 100)).toBeUndefined()
  expect(pdfRangeError(10, 40, 100)).toContain('30')
})
