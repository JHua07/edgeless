import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadCanvasFile } from './canvas-export'

describe('Android native bridge hooks', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('delegates canvas file export to EdgelessAndroid.saveBase64File when present', async () => {
    const saveBase64File = vi.fn().mockReturnValue(true)
    vi.stubGlobal('window', { EdgelessAndroid: { saveBase64File } })
    const blob = new Blob([new Uint8Array([104, 101, 108, 108, 111])], { type: 'image/png' })
    downloadCanvasFile(blob, '测试笔记', 'png')
    await vi.waitFor(() => expect(saveBase64File).toHaveBeenCalledTimes(1))
    expect(saveBase64File).toHaveBeenCalledWith('测试笔记.png', 'image/png', btoa('hello'))
  })
})
