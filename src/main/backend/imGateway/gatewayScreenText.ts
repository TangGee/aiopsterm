export const gatewayScreenTailLines = 120
export const gatewayScreenCharLimit = 24000

export const gatewayScreenTail = (text: string): string => {
  if (text.length <= gatewayScreenCharLimit) return text
  // Do not start the retained tail in the middle of a UTF-16 surrogate pair.
  return '[仅显示末尾内容]\n' + text.slice(-gatewayScreenCharLimit).replace(/^[\uDC00-\uDFFF]/, '')
}
