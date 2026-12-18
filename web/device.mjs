export const ERASE_SIZE = 4096
export const PAGE_SIZE = 256

export function validateRange(offset, length, limit) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) ||
      offset < 0 || length <= 0 || offset > limit || length > limit - offset) {
    throw new RangeError('Flash 範囲が無効です')
  }
}

export function validatePartition(profile, partitionId) {
  const partition = profile.partitions.find(({ id }) => id === partitionId)
  if (!partition) throw new Error('LittleFS パーティションを明示的に選択してください')
  validateRange(partition.offset, partition.length, profile.capacity)
  if (partition.length < 2 * ERASE_SIZE || partition.offset % ERASE_SIZE ||
      partition.length % ERASE_SIZE) throw new Error('LittleFS の境界が消去ブロックに揃っていません')
  for (const range of profile.protected) {
    validateRange(range.offset, range.length, profile.capacity)
    if (partition.offset < range.offset + range.length && range.offset < partition.offset + partition.length) {
      throw new Error('LittleFS が保護領域と重複しています')
    }
  }
  return partition
}

export class ImageBackend {
  #bytes
  constructor(bytes) {
    this.#bytes = bytes.slice()
  }
  get capacity() { return this.#bytes.length }
  async read(offset, length, { signal } = {}) {
    signal?.throwIfAborted()
    validateRange(offset, length, this.capacity)
    return this.#bytes.slice(offset, offset + length)
  }
}

export class VirtualNorBackend {
  #bytes
  constructor(bytes) {
    if (!bytes.length || bytes.length % ERASE_SIZE) throw new RangeError('NOR ジオメトリが無効です')
    this.#bytes = bytes.slice()
  }
  get capacity() { return this.#bytes.length }
  async read(offset, length, { signal } = {}) {
    signal?.throwIfAborted()
    validateRange(offset, length, this.capacity)
    return this.#bytes.slice(offset, offset + length)
  }
  eraseBlock(offset) {
    validateRange(offset, ERASE_SIZE, this.capacity)
    if (offset % ERASE_SIZE) throw new RangeError('消去アラインメント')
    this.#bytes.fill(0xff, offset, offset + ERASE_SIZE)
  }
  programPage(offset, data) {
    validateRange(offset, data.length, this.capacity)
    if (offset % PAGE_SIZE || data.length !== PAGE_SIZE) throw new RangeError('書込みアラインメント')
    if (data.some((value, i) => (this.#bytes[offset + i] & value) !== value)) {
      throw new Error('NOR の 0→1 書込みを拒否しました')
    }
    this.#bytes.set(data, offset)
  }
}

export const equalBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i])

export async function sha256(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function flashBackup(backend, options = {}) {
  const bytes = await backend.read(0, backend.capacity, options)
  if (bytes.length !== backend.capacity) throw new Error('バックアップが短すぎます')
  return { bytes, hash: await sha256(bytes) }
}

export function workingCopy(profile, partitionId, backup) {
  const { offset, length } = validatePartition(profile, partitionId)
  if (backup.bytes.length !== profile.capacity) throw new Error('Flash 全体のバックアップが必要です')
  return backup.bytes.slice(offset, offset + length)
}

export function blockDiff(original, edited, partitionOffset) {
  if (original.length !== edited.length || !original.length ||
      original.length % ERASE_SIZE || !Number.isSafeInteger(partitionOffset) ||
      partitionOffset < 0 || partitionOffset % ERASE_SIZE ||
      !Number.isSafeInteger(partitionOffset + original.length)) {
    throw new Error('差分のジオメトリが無効です')
  }
  const changed = []
  for (let start = 0; start < edited.length; start += ERASE_SIZE) {
    const end = start + ERASE_SIZE
    if (!equalBytes(original.subarray(start, end), edited.subarray(start, end))) {
      changed.push({ offset: partitionOffset + start, length: ERASE_SIZE })
    }
  }
  return changed
}

// 故障時もバックアップを保持し、変更された仮想Flashを呼び出し元に残す。
export async function simulateWrite({ nor, profile, partitionId, backup, edited, remount, fault, signal }) {
  if (!(nor instanceof VirtualNorBackend)) throw new Error('この操作は仮想 NOR 専用です')
  const { offset, length } = validatePartition(profile, partitionId)
  const baseline = { bytes: backup.bytes.slice(), hash: backup.hash }
  const original = workingCopy(profile, partitionId, baseline)
  const target = edited.slice()
  const diff = blockDiff(original, target, offset)
  if (nor.capacity !== profile.capacity || baseline.hash !== await sha256(baseline.bytes) ||
      !equalBytes(await nor.read(0, nor.capacity, { signal }), baseline.bytes)) {
    throw new Error('バックアップと現在の Flash が一致しません')
  }
  await remount(target.slice())
  for (const { offset: address } of diff) {
    signal?.throwIfAborted()
    nor.eraseBlock(address)
    await fault?.('erase', address)
    for (let page = 0; page < ERASE_SIZE; page += PAGE_SIZE) {
      signal?.throwIfAborted()
      const start = address - offset + page
      nor.programPage(address + page, target.subarray(start, start + PAGE_SIZE))
      await fault?.('program', address + page)
    }
  }
  const final = await nor.read(0, nor.capacity, { signal })
  if (!equalBytes(final.subarray(0, offset), baseline.bytes.subarray(0, offset)) ||
      !equalBytes(final.subarray(offset + length), baseline.bytes.subarray(offset + length))) {
    throw new Error('パーティション外の Flash が変化しました')
  }
  const actual = final.subarray(offset, offset + length)
  if (!equalBytes(actual, target)) throw new Error('Readback Verify に失敗しました')
  await remount(actual)
  signal?.throwIfAborted()
  return diff
}
