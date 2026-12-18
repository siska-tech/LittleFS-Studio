import { ERASE_SIZE, PAGE_SIZE } from './device.mjs'

export const minImageSize = 128 * 1024
export const maxImageSize = 16 * 1024 * 1024
export const imageSizes = Object.freeze([128, 256, 512, 1024, 2048, 4096, 8192, 16384])

export function imageGeometry(text) {
  const value = /^\d{1,5}$/.test(text) ? Number(text) : NaN
  const bytes = value * 1024
  if (!Number.isSafeInteger(bytes) || bytes < minImageSize ||
      bytes > maxImageSize || bytes % ERASE_SIZE) {
    throw new RangeError('容量は 128〜16,384 KiB の範囲で、4 KiB の倍数を指定してください。')
  }
  const input = new Uint8Array(4)
  new DataView(input.buffer).setUint32(0, bytes, true)
  return { input, bytes, blocks: bytes / ERASE_SIZE, blockSize: ERASE_SIZE, programSize: PAGE_SIZE }
}
