// @vitest-environment jsdom
// test/dom/rail-tip.test.ts: the rail's one name tip (R9). Places and marks carry their name in
// data-tip and their keys in data-keys; one #railTip shows them beside the hovered or focused button
// and leaves on blur, pointer leave, Escape and a #rail scroll, never taking a dialog's Escape.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installRailTip } from '../../public/rail-tip.js'

let rail: HTMLElement
let tip: HTMLElement
let home: HTMLButtonElement
let garden: HTMLButtonElement
let plain: HTMLButtonElement
let list: HTMLElement

beforeEach(() => {
  document.body.innerHTML = `
    <aside class="sidebar-shell">
      <nav id="rail">
        <button id="home" type="button" data-tip="Home" data-keys="G D">H</button>
        <button id="garden" type="button" data-tip="garden · 2 waiting">g</button>
        <button id="plain" type="button">no tip</button>
      </nav>
      <div id="railTip" class="rail-tip" aria-hidden="true" hidden></div>
    </aside>`
  rail = document.querySelector('aside')!
  tip = document.getElementById('railTip')!
  home = document.getElementById('home') as HTMLButtonElement
  garden = document.getElementById('garden') as HTMLButtonElement
  plain = document.getElementById('plain') as HTMLButtonElement
  list = document.getElementById('rail')!
  home.getBoundingClientRect = () => ({ top: 100, right: 52, height: 40, left: 12, bottom: 140, width: 40, x: 12, y: 100, toJSON: () => ({}) }) as DOMRect
})

const pointer = (type: string, target: Element, relatedTarget: Element | null = null): void => {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget }))
}

it('shows the name and keys on focus, 10 px right of the button', () => {
  installRailTip({ rail, tip })
  home.focus()
  expect(tip.hidden).toBe(false)
  expect(tip.textContent).toBe('HomeG D')
  expect(tip.querySelector('kbd')!.textContent).toBe('G D')
  expect(tip.style.left).toBe('62px')
  expect(tip.getAttribute('aria-hidden')).toBe('true')
})

it('shows on pointer over and hides on pointer leave', () => {
  installRailTip({ rail, tip })
  pointer('pointerover', home)
  expect(tip.hidden).toBe(false)
  expect(tip.textContent).toBe('HomeG D')
  pointer('pointerout', home, document.body)
  expect(tip.hidden).toBe(true)
})

it('hides on blur, on Escape and on #rail scroll', () => {
  installRailTip({ rail, tip })
  home.focus()
  expect(tip.hidden).toBe(false)
  home.blur()
  expect(tip.hidden).toBe(true)

  home.focus()
  expect(tip.hidden).toBe(false)
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  home.dispatchEvent(escape)
  expect(tip.hidden).toBe(true)
  expect(escape.defaultPrevented).toBe(false)

  pointer('pointerover', home)
  expect(tip.hidden).toBe(false)
  list.dispatchEvent(new Event('scroll'))
  expect(tip.hidden).toBe(true)
})

it('never shows for an element without data-tip', () => {
  installRailTip({ rail, tip })
  plain.focus()
  expect(tip.hidden).toBe(true)
  pointer('pointerover', plain)
  expect(tip.hidden).toBe(true)
  expect(tip.textContent).toBe('')
})

it('writes no kbd when data-keys is missing or empty', () => {
  installRailTip({ rail, tip })
  garden.focus()
  expect(tip.hidden).toBe(false)
  expect(tip.textContent).toBe('garden · 2 waiting')
  expect(tip.querySelector('kbd')).toBeNull()
  garden.dataset.keys = ''
  garden.blur()
  garden.focus()
  expect(tip.textContent).toBe('garden · 2 waiting')
  expect(tip.querySelector('kbd')).toBeNull()
})

it('hide() hides it', () => {
  const railTip = installRailTip({ rail, tip })
  home.focus()
  expect(tip.hidden).toBe(false)
  railTip.hide()
  expect(tip.hidden).toBe(true)
})

it('never shows for a button whose popup is open, and shows again once it closes', () => {
  // the open popup sits where the tip would: the button's name is already in the popup's heading
  installRailTip({ rail, tip })
  garden.setAttribute('aria-expanded', 'true')
  garden.focus()
  expect(tip.hidden).toBe(true)
  pointer('pointerover', garden)
  expect(tip.hidden).toBe(true)
  garden.setAttribute('aria-expanded', 'false')
  pointer('pointerover', garden)
  expect(tip.hidden).toBe(false)
  expect(tip.textContent).toBe('garden · 2 waiting')
})

it('shows no tip for a mark #rail has scrolled out of view, as when a poll hands focus back to it', () => {
  installRailTip({ rail, tip })
  const box = (top: number, height: number) => () => ({ top, bottom: top + height, height, left: 12, right: 52, width: 40, x: 12, y: top, toJSON: () => ({}) }) as DOMRect
  list.getBoundingClientRect = box(200, 400)
  // above the rail's box: the rail was scrolled down past it
  garden.getBoundingClientRect = box(120, 40)
  garden.focus()
  expect(tip.hidden).toBe(true)
  garden.blur()
  // half shown at the rail's top: its middle is inside, so the tip stands beside what shows
  garden.getBoundingClientRect = box(185, 40)
  garden.focus()
  expect(tip.hidden).toBe(false)
  expect(tip.textContent).toBe('garden · 2 waiting')
})

describe('the open rail (release 7): names are drawn, so the tip shows only a cut name and a place\'s keys', () => {
  afterEach(() => { delete document.documentElement.dataset.rail })
  const named = (button: HTMLElement, text: string, cut: boolean) => {
    const name = document.createElement('span')
    name.className = 'rail-name'
    name.textContent = text
    Object.defineProperty(name, 'scrollWidth', { value: cut ? 240 : 120, configurable: true })
    Object.defineProperty(name, 'clientWidth', { value: 120, configurable: true })
    button.replaceChildren(name)
    return name
  }

  it('shows no tip for a mark whose whole name is drawn, and the whole tip for one cut with an ellipsis', () => {
    document.documentElement.dataset.rail = 'open'
    installRailTip({ rail, tip })
    named(garden, 'garden', false)
    pointer('pointerover', garden)
    expect(tip.hidden).toBe(true)
    garden.focus()
    expect(tip.hidden).toBe(true)
    garden.blur()
    named(garden, 'garden-of-the-long-terraces', true)
    pointer('pointerover', garden)
    expect(tip.hidden).toBe(false)
    expect(tip.textContent).toBe('garden · 2 waiting')
  })

  it('still shows a place\'s name and keys, which the open rail does not draw', () => {
    document.documentElement.dataset.rail = 'open'
    installRailTip({ rail, tip })
    const name = document.createElement('span')
    name.className = 'tab-name'
    name.textContent = 'Home'
    home.replaceChildren(name)
    home.focus()
    expect(tip.hidden).toBe(false)
    expect(tip.textContent).toBe('HomeG D')
  })

  it('shows every tip while the rail is closed, as before', () => {
    document.documentElement.dataset.rail = 'closed'
    installRailTip({ rail, tip })
    named(garden, 'garden', false)
    pointer('pointerover', garden)
    expect(tip.hidden).toBe(false)
  })
})
