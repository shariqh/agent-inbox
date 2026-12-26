// Each project keeps a colour slot (design section 5, "a hue a name"): six
// slots by first sight, then stone. The stylesheet paints a slot through the
// --app-p1 to --app-p6 and --app-p-stone tokens, so a slot holds in both themes
// and this file writes no colour. Pure apart from the injected key-value store:
// no DOM, no global localStorage.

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
  return map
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
    const today = new Date(nowMs).setHours(0, 0, 0, 0)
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

// Color is never the only carrier (§2): the All view puts this label beside the
// dot so a deuteranope reads the project without the hue.
export function projectMonogram(name) {
  const words = String(name ?? '').split(/[^a-zA-Z0-9]+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
}
