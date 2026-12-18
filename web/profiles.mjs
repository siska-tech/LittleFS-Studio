// Flash capacity of original Raspberry Pi modules. Check the installed module before selecting.
export const referenceBoards = Object.freeze([
  Object.freeze({ id: 'pico-pico-w', chip: 'RP2040', capacity: 2 * 1024 * 1024, name: 'Pico / Pico W (2 MiB)' }),
  Object.freeze({ id: 'pico-2-pico-2-w', chip: 'RP2350', capacity: 4 * 1024 * 1024, name: 'Pico 2 / Pico 2 W (4 MiB)' }),
])

// LittleDOrS 9d3632b3903d6739901109442ac0c809cd2fada3
// crates/littledors-storage/src/flash_layout.rs
export function littleDOrSProfile(board, layout) {
  const core = { 'core-256k': 0x40000, 'core-512k': 0x80000 }
  if (!Object.hasOwn(core, layout) || !referenceBoards.includes(board)) throw new Error('未確認のレイアウトです')
  const start = core[layout]
  const end = 0x200000
  const boot = board.chip === 'RP2040' ? 256 : 0
  const protectedRanges = [{ id: 'core', offset: boot, length: start - boot }]
  if (boot) protectedRanges.push({ id: 'boot2', offset: 0, length: boot })
  if (board.capacity > end) protectedRanges.push({ id: 'xip', offset: end, length: board.capacity - end })
  return {
    id: layout, capacity: board.capacity, protected: protectedRanges,
    partitions: [{ id: 'littlefs', offset: start, length: end - start }],
  }
}

export const simulationProfile = Object.freeze({
  id: 'synthetic-nor',
  capacity: 256 * 1024,
  protected: Object.freeze([
    Object.freeze({ id: 'boot', offset: 0, length: 4096 }),
    Object.freeze({ id: 'core', offset: 4096, length: 61440 }),
    Object.freeze({ id: 'xip', offset: 196608, length: 65536 }),
  ]),
  partitions: Object.freeze([Object.freeze({ id: 'littlefs', offset: 65536, length: 131072 })]),
})
