export const PANE_DEFAULTS = Object.freeze({ inspector: 640 })

// The rail's fixed width (--rail-w in style.css): it never resizes, so the inspector fits beside it.
export const RAIL_WIDTH = 64

const LIMITS = Object.freeze({
  inspector: { min: 360, max: 720 },
  centerMin: 400,
  fixedChrome: 92,
  inspectorEdge: 28,
})

function finite(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function resolvePaneLayout(viewportWidth, preferences = {}) {
  const viewport = Math.max(0, finite(viewportWidth, 0))
  const preferred = finite(preferences.inspector, PANE_DEFAULTS.inspector)
  const limit = LIMITS.inspector
  const max = Math.max(limit.min, Math.min(limit.max, viewport - RAIL_WIDTH - LIMITS.fixedChrome - LIMITS.centerMin))
  const inspector = clamp(preferred, limit.min, max)

  return {
    inspector: { value: Math.round(inspector), min: limit.min, max: Math.round(max) },
    center: Math.max(0, Math.round(viewport - RAIL_WIDTH - inspector - LIMITS.fixedChrome)),
  }
}

export function paneValueFromPointer(kind, clientX, viewportWidth) {
  return finite(viewportWidth, 0) - LIMITS.inspectorEdge - finite(clientX, 0)
}

export function paneKeyValue(kind, key, current, min, max, largeStep = false) {
  const value = finite(current, 0)
  const step = largeStep ? 40 : 16
  if (key === 'Home') return min
  if (key === 'End') return max
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null
  // the inspector grows to the left, so the arrows are mirrored
  const direction = key === 'ArrowRight' ? -1 : 1
  return clamp(value + direction * step, min, max)
}
