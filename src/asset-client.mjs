import { averageHash, colorSignature, mergeSignatures } from './asset-signature.mjs'

const THUMB = 384
const MAX_ORIGINAL = 200 * 1024 * 1024

function drawSmall(source, width, height) {
  const canvas = document.createElement('canvas')
  canvas.width = 8
  canvas.height = 8
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(source, 0, 0, 8, 8)
  return context.getImageData(0, 0, 8, 8).data
}

function signatureFrom(pixels) {
  const luminance = []
  const colors = []
  for (let index = 0; index < 64; index++) {
    const red = pixels[index * 4]
    const green = pixels[index * 4 + 1]
    const blue = pixels[index * 4 + 2]
    luminance.push(0.2126 * red + 0.7152 * green + 0.0722 * blue)
    colors.push((red + green + blue) / 3)
  }
  return mergeSignatures(averageHash(luminance), colorSignature(colors))
}

function thumbnailFrom(source, width, height, type = 'image/png') {
  const scale = Math.min(1, THUMB / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(source, 0, 0, canvas.width, canvas.height)
  return new Promise(resolve => canvas.toBlob(resolve, type, 0.84))
}

export async function inspectImageFile(file) {
  if (!file || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('请选择 PNG、JPG 或 WebP 图片。')
  if (file.size > MAX_ORIGINAL) throw new Error('单个素材不能超过 200 MB。')
  const bitmap = await createImageBitmap(file)
  try {
    if (bitmap.width > 20000 || bitmap.height > 20000 || bitmap.width * bitmap.height > 100000000) {
      throw new Error('图片尺寸超过 20000 像素或一亿像素上限。')
    }
    const original = new Uint8Array(await file.arrayBuffer())
    const thumbBlob = await thumbnailFrom(bitmap, bitmap.width, bitmap.height)
    if (!thumbBlob) throw new Error('无法生成缩略图。')
    return { original, thumb: new Uint8Array(await thumbBlob.arrayBuffer()), width: bitmap.width, height: bitmap.height,
      signature: signatureFrom(drawSmall(bitmap, bitmap.width, bitmap.height)), mime: file.type }
  } finally { bitmap.close() }
}

export async function inspectVideoFile(file) {
  if (!file || !['video/mp4', 'video/webm'].includes(file.type)) throw new Error('请选择 MP4 或 WebM 视频。')
  if (file.size > MAX_ORIGINAL) throw new Error('单个素材不能超过 200 MB。')
  const original = new Uint8Array(await file.arrayBuffer())
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  try {
    await new Promise((resolve, reject) => {
      video.preload = 'auto'
      video.muted = true
      video.playsInline = true
      video.onloadedmetadata = resolve
      video.onerror = () => reject(new Error('视频无法解码，请换用可播放的 MP4 或 WebM。'))
      video.src = url
    })
    if (!Number.isFinite(video.duration) || video.duration <= 0) throw new Error('视频时长无效。')
    if (video.videoWidth > 20000 || video.videoHeight > 20000 || video.videoWidth * video.videoHeight > 100000000) {
      throw new Error('视频画面尺寸超过上限。')
    }
    video.currentTime = Math.min(1, Math.max(0, video.duration / 3))
    await new Promise((resolve, reject) => {
      video.onseeked = resolve
      video.onerror = () => reject(new Error('无法读取视频缩略帧。'))
    })
    const thumbBlob = await thumbnailFrom(video, video.videoWidth, video.videoHeight)
    if (!thumbBlob) throw new Error('无法生成视频缩略图。')
    return { original, thumb: new Uint8Array(await thumbBlob.arrayBuffer()), width: video.videoWidth, height: video.videoHeight,
      signature: signatureFrom(drawSmall(video, video.videoWidth, video.videoHeight)), mime: file.type }
  } finally {
    video.removeAttribute('src')
    URL.revokeObjectURL(url)
  }
}

export async function inspectAssetFile(file) {
  if (!file) throw new Error('请选择素材文件。')
  if (file.type.startsWith('video/')) return inspectVideoFile(file)
  return inspectImageFile(file)
}

export async function signatureFromFile(file) {
  if (!file) return null
  if (file.type.startsWith('video/')) return (await inspectVideoFile(file)).signature
  return (await inspectImageFile(file)).signature
}

export async function signatureFromUrl(url) {
  if (!url) return null
  const response = await fetch(url)
  if (!response.ok) throw new Error('无法读取素材预览。')
  return signatureFromFile(await response.blob())
}

export async function signatureFromBlob(blob) {
  if (!blob) return null
  return signatureFromFile(new File([blob], 'query.png', { type: blob.type || 'image/png' }))
}
