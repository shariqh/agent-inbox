// The two kinds of Settings row the groups share (public/settings-groups.js): a switch, which is
// the app's checkbox on the right of its label, and a choice of a few, which is a segmented row of
// radios, one radio group for assistive technology. A hint line goes under the label only where a
// row is given one. Every string is set as text.
let hints = 0

const make = (documentRef, tag, className, text) => {
  const el = documentRef.createElement(tag)
  if (className) el.className = className
  if (text !== undefined) el.textContent = text
  return el
}

function labelOf(documentRef, label, hint, describe) {
  const text = make(documentRef, 'span', 'settings-row-text')
  text.append(make(documentRef, 'span', 'settings-row-label', label))
  if (hint) {
    const line = make(documentRef, 'small', 'settings-row-hint', hint)
    line.id = `settings-hint-${++hints}`
    describe.setAttribute('aria-describedby', line.id)
    text.append(line)
  }
  return text
}

/** A label, an optional hint under it, and `input` (made a checkbox) on the right; the whole row is the label. */
export function switchRow(documentRef, { label, hint = '', input }) {
  const row = make(documentRef, 'label', 'settings-row settings-switch-row')
  input.type = 'checkbox'
  row.append(labelOf(documentRef, label, hint, input), input)
  return row
}

/** A label and its choices as one segmented radio group; `onChoose(value)` runs for the one chosen. */
export function segmentedRow(documentRef, { label, name, choices, value, onChoose, hint = '' }) {
  const row = make(documentRef, 'div', 'settings-row')
  const group = make(documentRef, 'div', 'settings-segmented')
  group.setAttribute('role', 'radiogroup')
  group.setAttribute('aria-label', label)
  const radios = choices.map(([choice, text]) => {
    const segment = make(documentRef, 'label', 'settings-segment')
    const input = make(documentRef, 'input')
    input.type = 'radio'
    input.name = name
    input.value = choice
    input.checked = choice === value
    input.addEventListener('change', () => { if (input.checked) onChoose(choice) })
    segment.append(input, make(documentRef, 'span', '', text))
    group.append(segment)
    return input
  })
  row.append(labelOf(documentRef, label, hint, group), group)
  return {
    row,
    set(next) {
      for (const radio of radios) radio.checked = radio.value === next
    },
    radios,
  }
}
