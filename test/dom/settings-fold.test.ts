// @vitest-environment jsdom
// test/dom/settings-fold.test.ts: a Settings group's fold (F5, F8). It names, as text, the controls
// its group draws only in other states, stays closed when new, and rebuilds only when its list of
// entries changes, so a poll that repaints the same list moves nothing and keeps it open.
import { beforeEach, describe, expect, it } from 'vitest'
import { paintFold } from '../../public/settings-rows.js'
import type { SettingEntry } from '../../public/settings-index.js'
import { useDomTest } from './harness.js'

useDomTest()

const relayOff: SettingEntry = { id: 'macs.relay-turn-off', group: 'macs', label: 'Turn off', when: 'the relay is on', selector: '#relay-turn-off', within: '#relay-settings', keywords: [], weak: true }
const relayKey: SettingEntry = { id: 'macs.relay-key', group: 'macs', label: 'Create connector key', when: 'the relay is connected', selector: '#relay-create', within: '#relay-settings', keywords: [], weak: true }
const driveMine: SettingEntry = { id: 'drive.mine', group: 'drive', label: 'This Mac’s Inbox', when: 'another Mac’s Inbox is in use', selector: '#shared-settings-mine', within: '#settings-group-drive', keywords: [], weak: true }

let fold: HTMLDetailsElement

beforeEach(() => {
  fold = document.body.appendChild(document.createElement('details'))
  fold.className = 'settings-fold'
})

const rows = () => [...fold.querySelectorAll<HTMLElement>('.settings-fold-row')]

describe('paintFold', () => {
  it('hides a fold with no entries', () => {
    paintFold(fold, [], document)
    expect(fold.hidden).toBe(true)
    paintFold(fold, [relayOff], document)
    expect(fold.hidden).toBe(false)
    paintFold(fold, [], document)
    expect(fold.hidden).toBe(true)
  })

  it('counts the entries and names each as text', () => {
    paintFold(fold, [relayOff, relayKey], document)
    expect(fold.hidden).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toBe('2 more that show in other states')
    expect(fold.querySelector('summary .settings-fold-mark')!.getAttribute('aria-hidden')).toBe('true')
    expect(fold.querySelector('summary .settings-fold-mark')!.textContent).toBe('')
    expect(fold.firstElementChild!.tagName).toBe('SUMMARY')
    expect(rows().map((r) => [r.getAttribute('data-setting'), r.firstElementChild!.textContent, r.querySelector('.settings-fold-when')!.textContent]))
      .toEqual([['macs.relay-turn-off', 'Turn off', 'Shows when: the relay is on'], ['macs.relay-key', 'Create connector key', 'Shows when: the relay is connected']])
    expect(rows().every((r) => r.tagName === 'DIV')).toBe(true)
    expect(fold.querySelector('.settings-fold-row :is(input, button, select, textarea, a)')).toBeNull()
  })

  it('says 1 more that shows in other states for one', () => {
    paintFold(fold, [driveMine], document)
    expect(fold.querySelector('summary')!.textContent).toBe('1 more that shows in other states')
    expect(rows().map((r) => r.dataset.setting)).toEqual(['drive.mine'])
  })

  it('leaves a new fold closed', () => {
    paintFold(fold, [relayOff, relayKey], document)
    expect(fold.open).toBe(false)
    expect(fold.hasAttribute('open')).toBe(false)
  })

  it('rebuilds only when its list of entries changes, and keeps open', () => {
    paintFold(fold, [relayOff, relayKey], document)
    const summary = fold.querySelector('summary')
    const first = rows()
    fold.open = true
    paintFold(fold, [relayOff, relayKey], document)
    expect(fold.querySelector('summary')).toBe(summary)
    expect(rows()).toHaveLength(2)
    rows().forEach((r, i) => expect(r).toBe(first[i]))
    expect(fold.open).toBe(true)

    paintFold(fold, [relayKey], document)
    expect(rows().map((r) => r.dataset.setting)).toEqual(['macs.relay-key'])
    expect(rows()[0]).not.toBe(first[1])
    expect(fold.querySelector('summary')!.textContent).toBe('1 more that shows in other states')
    expect(fold.open).toBe(true)
    // no attribute keeps the list
    expect([...fold.attributes].map((a) => a.name).sort()).toEqual(['class', 'open'])
  })

  it('keeps its summary, and the keyboard on it, when its list changes (WC-2)', () => {
    paintFold(fold, [relayOff, relayKey], document)
    const summary = fold.querySelector<HTMLElement>('summary')!
    summary.focus()
    expect(document.activeElement).toBe(summary)
    paintFold(fold, [relayKey], document)
    expect(fold.querySelector('summary')).toBe(summary)
    expect(document.activeElement).toBe(summary)
    expect([summary.textContent, summary.querySelectorAll('.settings-fold-mark').length]).toEqual(['1 more that shows in other states', 1])
    expect(fold.firstElementChild).toBe(summary)
    expect(rows().map((r) => r.dataset.setting)).toEqual(['macs.relay-key'])
    paintFold(fold, [relayOff, relayKey, driveMine], document)
    expect([fold.querySelector('summary'), document.activeElement, summary.textContent]).toEqual([summary, summary, '3 more that show in other states'])
    expect(rows().map((r) => r.dataset.setting)).toEqual(['macs.relay-turn-off', 'macs.relay-key', 'drive.mine'])
  })

  it('rebuilds after it was hidden and shown again with the same list', () => {
    paintFold(fold, [relayOff], document)
    paintFold(fold, [], document)
    paintFold(fold, [relayOff], document)
    expect([fold.hidden, rows().map((r) => r.dataset.setting)]).toEqual([false, ['macs.relay-turn-off']])
  })
})
