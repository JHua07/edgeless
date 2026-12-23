declare module 'mammoth/mammoth.browser' {
  interface MammothBrowser {
    convertToHtml(input: { arrayBuffer: ArrayBuffer }): Promise<{ value: string, messages: unknown[] }>
    extractRawText(input: { arrayBuffer: ArrayBuffer }): Promise<{ value: string, messages: unknown[] }>
  }
  const mammoth: MammothBrowser
  export default mammoth
}
