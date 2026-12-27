// Each project keeps a colour slot (design section 5, "a hue a name"): six
// slots by first sight, then stone. The stylesheet paints a slot through the
// --app-p1 to --app-p6 and --app-p-stone tokens, so a slot holds in both themes
// and this file writes no colour. Pure apart from the injected key-value store:
// no DOM, no global localStorage.
//
// Two calls. projectColor hands out: a place that shows current work calls it,
// and it stores a slot and moves the entry's clock. knownProjectColor only
// reads: Find and history call it, and a project with no live entry is stone
// there, with nothing stored. A stored map that names one slot twice keeps the
// entry seen later, then the name that sorts first by code unit; the others are
// dropped on read and given a slot again on their next projectColor call.

// one storage key holds the whole { project: { slot, seen } } map
const SLOT_STORE_KEY = 'agent-inbox-project-slots'
// an entry unseen for longer than this many days is dropped and its slot freed
const SLOT_DAYS = 30
const DAY_MS = 86_400_000
const SLOTS = ['1', '2', '3', '4', '5', '6']

// M9: the first letter or digit, in lower case; with neither, the first
// character (one code point, never half a pair); an empty name has none
function letterOf(name) {
  const found = name.match(/[\p{L}\p{N}]/u)
  return found ? found[0].toLocaleLowerCase('en') : ([...name][0] ?? '')
}

function colorOf(slot, letter) {
  return { slot, dot: slot === 'stone' ? 'var(--app-p-stone)' : `var(--app-p${slot})`, letter }
}

function isEntry(entry) {
  return !!entry && typeof entry === 'object'
    && (SLOTS.includes(entry.slot) || entry.slot === 'stone')
    && Number.isFinite(entry.seen)
}

// The map as stored, less anything malformed and anything older than SLOT_DAYS.
// Text that is not JSON, or JSON that is not a plain object, starts over.
// Reading the store may throw; the caller answers stone then.
function readSlots(store, today) {
  const raw = typeof store.getItem === 'function' ? store.getItem(SLOT_STORE_KEY) : store[SLOT_STORE_KEY]
  let parsed = null
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }
  const map = Object.create(null)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return map
  for (const [name, entry] of Object.entries(parsed)) {
    if (!isEntry(entry)) continue
    if (Math.round((today - entry.seen) / DAY_MS) > SLOT_DAYS) continue
    map[name] = { slot: entry.slot, seen: entry.seen }
  }
  // one holder per slot: the later seen wins, then the name first by code
  // unit. The rule reads only the entries, so every window keeps the same one.
  const holder = new Map()
  for (const [name, entry] of Object.entries(map)) {
    if (entry.slot === 'stone') continue
    const other = holder.get(entry.slot)
    if (other === undefined) { holder.set(entry.slot, name); continue }
    const kept = map[other]
    const wins = entry.seen > kept.seen || (entry.seen === kept.seen && name < other)
    delete map[wins ? other : name]
    if (wins) holder.set(entry.slot, name)
  }
  return map
}

function todayOf(nowMs) {
  return new Date(nowMs).setHours(0, 0, 0, 0)
}

function writeSlots(store, map) {
  const text = JSON.stringify(map)
  if (typeof store.setItem === 'function') store.setItem(SLOT_STORE_KEY, text)
  else store[SLOT_STORE_KEY] = text
}

// A project's slot, kept in the store by first sight. An entry seen today is
// returned with no write, so a render never writes storage twice in a day.
// With no store, or a store that throws, the answer is stone for this call.
export function projectColor(name, store, nowMs = Date.now()) {
  const key = typeof name === 'string' ? name : ''
  if (key === '') return colorOf('stone', '')
  const letter = letterOf(key)
  if (!store) return colorOf('stone', letter)
  try {
    const today = todayOf(nowMs)
    const map = readSlots(store, today)
    const known = map[key]
    if (known) {
      if (known.seen === today) return colorOf(known.slot, letter)
      known.seen = today
    } else {
      const taken = new Set(Object.values(map).map((entry) => entry.slot))
      map[key] = { slot: SLOTS.find((slot) => !taken.has(slot)) ?? 'stone', seen: today }
    }
    writeSlots(store, map)
    return colorOf(map[key].slot, letter)
  } catch {
    return colorOf('stone', letter)
  }
}

// A project's slot as stored, for Find and history: never writes, never moves
// an entry's clock. With no live entry, no store, or a store that throws, the
// answer is stone.
export function knownProjectColor(name, store, nowMs = Date.now()) {
  const key = typeof name === 'string' ? name : ''
  if (key === '') return colorOf('stone', '')
  const letter = letterOf(key)
  if (!store) return colorOf('stone', letter)
  try {
    const known = readSlots(store, todayOf(nowMs))[key]
    return colorOf(known ? known.slot : 'stone', letter)
  } catch {
    return colorOf('stone', letter)
  }
}
