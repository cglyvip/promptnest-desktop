export function averageHash(pixels) {
  if (!pixels || pixels.length !== 64) throw new Error('无法计算图片签名。')
  const average = pixels.reduce((sum, value) => sum + value, 0) / pixels.length
  return pixels.map(value => value >= average ? 1 : 0)
}

export function colorSignature(pixels) {
  if (!pixels || pixels.length !== 64) throw new Error('无法计算图片签名。')
  return pixels.map(value => Math.max(0, Math.min(1, value / 255)))
}

export function mergeSignatures(bits, colors) {
  return [...bits.map(value => value ? 1 : 0), ...colors]
}
