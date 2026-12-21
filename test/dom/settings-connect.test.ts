// @vitest-environment jsdom
// test/dom/settings-connect.test.ts — #617 PR 3c: Settings → “Use another Mac’s Inbox”, on this
// Mac’s own page, from a stubbed `agentInboxConnect` (the bridge electron/setup-preload.cjs exposes).
// Values are synthetic: `mbp.example.ts.net`, `MBP`.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import remoteConnect from '../../electron/remote-connect.cjs'
import { normaliseCode, refreshConnectSettings, renderConnectSettings } from '../../public/connect-settings.js'
import type { AllViewStatus } from '../../public/all-view.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ID = '0123abcd'
const ORIGIN = 'https://mbp.example.ts.net'

type State = 'online' | 'retrying' | 'refused' | null
interface Hub {
  id: string; label: string; origin: string; machine: string | null; state: State; reason: string | null; deskCommand?: string | null; scope?: string[] | null; guest?: boolean
  agents?: string[] | null; ownerName?: string | null
}
interface Join { project: string; hubProject: string }
interface View { available: boolean; keychain?: boolean; hub?: Hub | null; problem?: string | null; showing?: string | null; joins?: Join[]; mode?: 'this' | 'hub' | 'all' }

const hub = (state: State = 'online', reason: string | null = null, extra: Partial<Hub> = {}): Hub =>
  ({ id: ID, label: 'MBP', origin: ORIGIN, machine: 'MBP', state, reason, ...extra })
const NONE: View = { available: true, keychain: true, hub: null, problem: null, showing: null }
const UP_TO_DATE = { ok: true, phase: 'idle', version: '2.14.1', status: 'current', newer: null, canStart: false, reason: 'nothing_newer' }

/** A main process behind agentInboxConnect, as far as this section can tell. */
function connectBridge(start: View = NONE) {
  let view: View = structuredClone(start)
  const listeners = new Set<() => void>()
  const api = {
    view: vi.fn(async (): Promise<View> => structuredClone(view)),
    connect: vi.fn(async (_input: { address: string; code: string; replace?: boolean }): Promise<Record<string, unknown>> => ({ ok: false, reason: 'failed' })),
    forget: vi.fn(async (_id: string): Promise<Record<string, unknown>> => ({ ok: true })),
    show: vi.fn(async (id: string | null): Promise<Record<string, unknown>> => ({ ok: true, showing: id })),
    // #617 PR 4b: main's answer after its own native dialog
    setDeskCommand: vi.fn(async (_input: { id: string; command: string }): Promise<Record<string, unknown>> => ({ ok: true })),
    // #637: the other Mac's update, as main answers it
    hubUpdate: vi.fn(async (_id: string): Promise<Record<string, unknown>> => ({ ...UP_TO_DATE })),
    updateHub: vi.fn(async (_id: string): Promise<Record<string, unknown>> => ({ ok: true })),
    // task 4.2: main writes the join, and leaves it (posting to the hub when it can)
    joinProject: vi.fn(async (_id: string, project: string, hubProject: string): Promise<Record<string, unknown>> => {
      view = { ...view, joins: [...(view.joins ?? []), { project, hubProject }] }
      return { ok: true }
    }),
    leaveProject: vi.fn(async (project: string): Promise<Record<string, unknown>> => {
      view = { ...view, joins: (view.joins ?? []).filter((join) => join.project !== project) }
      return { ok: true, posted: true }
    }),
    onChange: vi.fn((callback: () => void) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }),
  }
  return Object.assign(api, {
    listeners,
    /** main changed something and says so */
    set(next: View) {
      view = structuredClone(next)
      for (const listener of [...listeners]) listener()
    },
    /** what view() answers next, without a change message */
    quietly(next: View) { view = structuredClone(next) },
  })
}

const localDesk = () => ({ connection: vi.fn(async () => ({ mode: 'local' })), onConnection: () => () => {}, available: async () => ({ open: false }) })
const hubDesk = () => ({ connection: vi.fn(async () => ({ mode: 'hub', label: 'MBP', state: 'online', version: '2.13.0' })), onConnection: () => () => {} })

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

let host: HTMLElement
// #637: follow-up reads of the other Mac's update, run by the test
let scheduled: Array<{ fn: () => void; ms: number }> = []
// #787: All's status as public/all-view.js offer() answers it, for the sections drawn with one
type Offer = AllViewStatus | null
function draw(api: ReturnType<typeof connectBridge> | null, desk: unknown = localDesk(), platform = 'MacIntel', projects: string[] = [], allStatus?: () => Promise<Offer>) {
  host = document.createElement('div')
  document.body.appendChild(host)
  scheduled = []
  return renderConnectSettings(host, {
    connect: () => api as never,
    desk: () => desk as never,
    documentRef: document,
    platform: () => platform,
    schedule: (fn, ms) => { scheduled.push({ fn, ms }) },
    projects: () => projects,
    allStatus,
  })
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null
const shown = (id: string) => {
  const el = $(id)
  if (!el || !document.contains(el)) return false
  for (let node: HTMLElement | null = el; node; node = node.parentElement) if (node.hidden) return false
  return true
}
const text = (id: string) => (shown(id) ? $(id)?.textContent ?? '' : '')
const type = (id: string, value: string) => {
  // the address and code fields show once Connect to another Mac is pressed, as a person would
  if ((id === 'connect-address' || id === 'connect-code') && !shown('connect-form') && shown('connect-open')) $('connect-open')!.click()
  const el = $<HTMLInputElement>(id)!
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
const submit = () => $('connect-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
const press = (id: string) => {
  if (!shown(id)) throw new Error(`press(): #${id} is not shown`)
  $(id)!.click()
}

beforeEach(() => {
  document.body.replaceChildren()
})
afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

// ── the reasons, from the controller's own declarations ─────────────────────

const dcts = readFileSync(join(ROOT, 'electron', 'remote-connect.d.cts'), 'utf8')
const typeBlock = (name: string) => {
  const at = dcts.indexOf(`export type ${name} =`)
  if (at < 0) throw new Error(`no type ${name} in remote-connect.d.cts`)
  const end = dcts.indexOf('\nexport ', at + 1)
  return dcts.slice(at, end < 0 ? undefined : end)
}
const words = (block: string) => [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
const HUB_REASONS = words(typeBlock('HubReason'))
const CONNECT_REASONS = [...new Set([
  ...words(typeBlock('ConnectReason')),
  ...HUB_REASONS,
  // ConnectAnswer adds these to ConnectReason
  ...words(/reason: ConnectReason \| ([^;]+);/.exec(typeBlock('ConnectAnswer'))?.[1] ?? ''),
])]
const STORE_PROBLEMS = words(typeBlock('StoreProblem'))
const FALLBACK = 'Agent Inbox couldn’t connect. Try again.'

describe('the controller’s lists, read from electron/remote-connect.d.cts', () => {
  it('are read, so a reason added there reaches the tests below', () => {
    expect(CONNECT_REASONS).toEqual(expect.arrayContaining(['unsupported', 'bad_code', 'hub_exists', 'no_cli', 'tagged_device', 'unreachable', 'refused', 'write_failed', 'too_large', 'forgotten', 'changed', 'failed']))
    expect(CONNECT_REASONS.length).toBeGreaterThanOrEqual(24)
    expect(STORE_PROBLEMS).toEqual(expect.arrayContaining(['unreadable', 'bad_file', 'newer_schema', 'forget_not_saved']))
  })
})

// ── where it is drawn ───────────────────────────────────────────────────────

describe('where the section is drawn', () => {
  it('nowhere without agentInboxConnect', async () => {
    expect(draw(null)).toBeNull()
    await flush()
    expect(host.childElementCount).toBe(0)
  })

  it('never on the hub’s page, and it asks main nothing there', async () => {
    const api = connectBridge()
    draw(api, hubDesk())
    await flush()
    expect($('connect-settings')).toBeNull()
    expect(api.view).not.toHaveBeenCalled()
    expect(api.onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['no agentInboxDesk', null],
    ['a desk that answers null', { connection: async () => null }],
    ['a desk that throws', { connection: async () => { throw new Error('gone') } }],
  ])('not with %s', async (_name, desk) => {
    const api = connectBridge()
    draw(api, desk)
    await flush()
    expect($('connect-settings')).toBeNull()
    expect(api.view).not.toHaveBeenCalled()
  })

  it('on this Mac’s own page, under the Macs group’s own name (no heading of its own)', async () => {
    draw(connectBridge())
    await flush()
    expect(shown('connect-settings')).toBe(true)
    expect($('connect-settings')?.querySelector('h3')).toBeNull()
  })
})

// ── not available ───────────────────────────────────────────────────────────

describe('when it is not available', () => {
  it.each([
    ['a Mac, in a viewer the app does not own', 'MacIntel', { available: false }, 'Another Agent Inbox viewer is running on this Mac, so this window can’t use another Mac’s Inbox. Quit it, then reopen Agent Inbox.'],
    ['another system', 'Win32', { available: false }, 'Using another Mac’s Inbox works only on macOS.'],
    ['a Mac without the Keychain', 'MacIntel', { ...NONE, keychain: false }, 'Agent Inbox can’t use this Mac’s Keychain, so it can’t keep the other Mac’s key safe. Unlock this Mac, choose Allow if macOS asks, then open Settings again.'],
  ])('says one sentence for %s, and draws no form', async (_name, platform, view, sentence) => {
    draw(connectBridge(view as View), localDesk(), platform)
    await flush()
    expect(text('connect-hint')).toBe(sentence)
    expect(shown('connect-form')).toBe(false)
    expect(shown('connect-open')).toBe(false)
    expect(shown('connect-hub')).toBe(false)
  })
})

// ── no Mac connected ────────────────────────────────────────────────────────

describe('with no Mac connected', () => {
  it('offers Connect to another Mac, which asks for the address and the code, with one line of help', async () => {
    draw(connectBridge())
    await flush()
    expect(shown('connect-form')).toBe(false)
    expect(text('connect-hint')).toBe('')
    expect(text('connect-open')).toBe('Connect to another Mac')
    press('connect-open')
    expect(shown('connect-open')).toBe(false)
    expect(shown('connect-form')).toBe(true)
    expect(document.activeElement).toBe($('connect-address'))
    expect(shown('connect-hub')).toBe(false)
    const address = $<HTMLInputElement>('connect-address')!
    const code = $<HTMLInputElement>('connect-code')!
    expect(document.querySelector(`label[for="connect-address"]`)?.textContent).toBe('Address')
    expect(document.querySelector(`label[for="connect-code"]`)?.textContent).toBe('Code')
    expect(address.placeholder).toBe('mac-name.tail1234.ts.net')
    expect(code.placeholder).toBe('10 letters and digits')
    expect($('connect-submit')?.textContent).toBe('Connect')
    expect(($('connect-submit') as HTMLButtonElement).type).toBe('submit')
    expect(text('connect-hint')).toBe('On the other Mac, Settings → Macs → Add a Mac shows both.')
    expect(text('connect-message')).toBe('')
  })

  it('sends the code as typed, cleaned the hub’s way, and the address trimmed', async () => {
    const api = connectBridge()
    draw(api)
    await flush()
    type('connect-address', '  mbp.example.ts.net ')
    type('connect-code', 'abcd-efgh jk')
    submit()
    await flush()
    expect(api.connect).toHaveBeenCalledTimes(1)
    expect(api.connect).toHaveBeenCalledWith({ address: 'mbp.example.ts.net', code: 'ABCDEFGHJK', replace: false })
  })

  it('reads I, L and O the hub’s way', async () => {
    const api = connectBridge()
    draw(api)
    await flush()
    type('connect-address', 'mbp.example.ts.net')
    type('connect-code', 'il0o-12 3456')
    submit()
    await flush()
    expect(api.connect).toHaveBeenCalledWith({ address: 'mbp.example.ts.net', code: '1100123456', replace: false })
  })

  it.each([
    ['too short', '12345'],
    ['too long', '12345678901'],
    ['a letter the code never uses', 'ABCDEFGHJU'],
    ['a character it never accepts', 'ABCDE/FGHJ'],
    ['empty', ''],
  ])('never sends a code that is %s, and says what a code is', async (_name, code) => {
    const api = connectBridge()
    draw(api)
    await flush()
    type('connect-address', 'mbp.example.ts.net')
    type('connect-code', code)
    submit()
    await flush()
    expect(api.connect).not.toHaveBeenCalled()
    expect(text('connect-message')).toBe('The code is 10 letters and digits. Check it on the other Mac and try again.')
  })

  it('never sends an empty address', async () => {
    const api = connectBridge()
    draw(api)
    await flush()
    type('connect-address', '   ')
    type('connect-code', 'ABCDEFGHJK')
    submit()
    await flush()
    expect(api.connect).not.toHaveBeenCalled()
    expect(text('connect-message')).toBe('Enter the other Mac’s address.')
  })

  it('disables every control and says “Connecting…” while it connects, then shows the Mac', async () => {
    const api = connectBridge()
    let answer!: (value: Record<string, unknown>) => void
    api.connect.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    draw(api)
    await flush()
    type('connect-address', 'mbp.example.ts.net')
    type('connect-code', 'ABCDEFGHJK')
    $('connect-submit')!.focus()
    submit()
    await flush()
    expect(text('connect-busy')).toBe('Connecting…')
    const controls = [...$('connect-settings')!.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')]
    expect(controls.length).toBeGreaterThanOrEqual(3)
    for (const control of controls) expect(control.disabled, control.id || control.textContent || '').toBe(true)
    // a second press while busy sends nothing more
    submit()
    // main stores the hub while the first check runs: the form stays until the answer
    api.set({ ...NONE, hub: hub('retrying', 'connecting') })
    await flush()
    expect(text('connect-busy')).toBe('Connecting…')
    expect(shown('connect-hub')).toBe(false)
    api.quietly({ ...NONE, hub: hub('online') })
    answer({ ok: true, id: ID, label: 'MBP', state: 'online', reason: null })
    await flush()
    expect(api.connect).toHaveBeenCalledTimes(1)
    expect(text('connect-busy')).toBe('')
    expect(shown('connect-form')).toBe(false)
    expect(text('connect-hub-name')).toBe('MBP')
    // the pressed Connect has gone: focus goes to the next thing to do, not to the page's body
    expect(document.activeElement).toBe($('connect-show'))
    for (const control of [...$('connect-settings')!.querySelectorAll<HTMLButtonElement>('button')].filter((b) => shown(b.id))) {
      expect(control.disabled, control.id).toBe(false)
    }
  })
})

// ── refusals ────────────────────────────────────────────────────────────────

const SENTENCES: Record<string, string> = {
  unsupported: 'Using another Mac’s Inbox works only on macOS.',
  no_keychain: 'Agent Inbox couldn’t use this Mac’s Keychain to keep the other Mac’s key safe. Unlock this Mac, choose Allow if macOS asks, then try again.',
  bad_address: 'That address isn’t right. Copy it from the other Mac: it looks like mac-name.tail1234.ts.net.',
  bad_code: 'The code is 10 letters and digits. Check it on the other Mac and try again.',
  newer_schema: 'A newer Agent Inbox saved this Mac’s connection. Update Agent Inbox on this Mac, then try again.',
  bad_file: 'This Mac’s saved connection can’t be used.',
  hub_exists: 'A Mac is already connected.',
  no_cli: 'Tailscale isn’t installed on this Mac. Install it, sign in, and try again.',
  failed: 'Something went wrong while connecting. Try again. If it keeps happening, check that Tailscale is running on this Mac.',
  not_running: 'Tailscale isn’t running on this Mac, or it’s signed out. Open Tailscale, sign in, and try again.',
  tagged_self: 'In Tailscale, this Mac belongs to a tag, not to your account. Sign this Mac in to Tailscale with your own account, then try again.',
  not_in_tailnet: 'That address isn’t in your Tailscale network. Copy the address the other Mac shows.',
  not_found: 'None of the devices in your Tailscale network has that address. Is the other Mac on and signed in to Tailscale?',
  duplicate_name: 'More than one device in your Tailscale network has that name. Rename one in Tailscale, then try again.',
  not_your_device: 'That Mac isn’t signed in to Tailscale with your account. Use a Mac signed in with your own account.',
  tagged_device: 'In Tailscale, that Mac belongs to a tag, not to your account. Use a Mac signed in to Tailscale with your own account.',
  unreachable: 'Couldn’t reach that Mac. Is it awake, with Agent Inbox open?',
  bad_certificate: 'That Mac’s HTTPS certificate isn’t valid, so nothing was sent. Check this Mac’s date and time, and press Test on the other Mac (Settings → Macs), then try again.',
  not_agent_inbox: 'That address doesn’t answer as an Agent Inbox. On the other Mac, check Settings → Macs → Let my other Macs use this Inbox.',
  refused: 'The other Mac said no. The code may be wrong or used up, or its sharing may not allow your Tailscale account. Make a new code there and try again.',
  write_failed: 'This Mac couldn’t save the connection. Try again.',
  too_large: 'This Mac couldn’t save the connection: its saved file is too large.',
  forgotten: 'You disconnected while it was connecting, so nothing is connected.',
  changed: 'The connection changed while it was connecting. Check what is connected, then try again.',
}

async function refusedWith(answer: Record<string, unknown>, view: View = NONE) {
  const api = connectBridge(view)
  api.connect.mockResolvedValue(answer)
  draw(api)
  await flush()
  type('connect-address', 'mbp.example.ts.net')
  type('connect-code', 'ABCDEFGHJK')
  submit()
  await flush()
  return api
}

describe('a refusal', () => {
  it.each(CONNECT_REASONS)('“%s” has its own sentence, and the form stays filled in', async (reason) => {
    await refusedWith({ ok: false, reason })
    const message = text('connect-message')
    expect(message).not.toBe('')
    expect(message).not.toBe(FALLBACK)
    expect(message).not.toMatch(/undefined|null|_|tailnet/)
    expect(SENTENCES[reason], `no sentence pinned here for ${reason}`).toBeDefined()
    expect(message).toBe(SENTENCES[reason])
    expect($<HTMLInputElement>('connect-address')?.value).toBe('mbp.example.ts.net')
    expect($<HTMLInputElement>('connect-code')?.value).toBe('ABCDEFGHJK')
    expect(text('connect-busy')).toBe('')
  })

  it('an unknown word gets the plain fallback', async () => {
    await refusedWith({ ok: false, reason: 'something_new' })
    expect(text('connect-message')).toBe(FALLBACK)
  })

  it.each(['write_failed', 'no_keychain', 'too_large', 'hub_exists'])('after pairing on the other Mac (%s), says to remove this Mac there', async (reason) => {
    await refusedWith({ ok: false, reason, pairedOnHub: true })
    expect(text('connect-message')).toBe('The other Mac now lists this Mac, but this Mac couldn’t save the connection. On the other Mac, remove this Mac under Settings → Macs, then try again with a new code.')
    expect(shown('connect-replace')).toBe(false)
  })

  it('a connect answered { available: false } asks main again and shows why it is not available', async () => {
    const api = connectBridge()
    api.connect.mockImplementation(async () => {
      api.quietly({ available: false })
      return { available: false }
    })
    draw(api)
    await flush()
    type('connect-address', 'mbp.example.ts.net')
    type('connect-code', 'ABCDEFGHJK')
    submit()
    await flush()
    expect(shown('connect-form')).toBe(false)
    expect(text('connect-hint')).toMatch(/^Another Agent Inbox viewer is running on this Mac/)
  })

  it('a connect that throws reads as the fallback, never a stuck “Connecting…”', async () => {
    const api = connectBridge()
    api.connect.mockRejectedValue(new Error('gone'))
    draw(api)
    await flush()
    type('connect-address', 'mbp.example.ts.net')
    type('connect-code', 'ABCDEFGHJK')
    submit()
    await flush()
    expect(text('connect-busy')).toBe('')
    expect(text('connect-message')).toBe(FALLBACK)
    expect(($('connect-submit') as HTMLButtonElement).disabled).toBe(false)
  })
})

// ── Replace it ──────────────────────────────────────────────────────────────

describe('Replace it', () => {
  it('after “a Mac is already connected”, asks inline, then connects again with replace: true', async () => {
    const api = await refusedWith({ ok: false, reason: 'hub_exists' })
    // main says what is stored now; the offer stays until the person answers it
    api.set({ ...NONE, hub: hub('online', null, { label: 'Studio' }) })
    await flush()
    expect(text('connect-message')).toBe('A Mac is already connected.')
    expect($('connect-replace')?.textContent).toBe('Replace it')
    press('connect-replace')
    await flush()
    expect(text('connect-confirm-text')).toBe('This Mac stops using Studio’s Inbox and uses the new one. Studio keeps this Mac in its list until you remove it there.')
    expect($('connect-confirm-yes')?.textContent).toBe('Replace')
    expect($('connect-confirm-no')?.textContent).toBe('Keep')
    expect(api.connect).toHaveBeenCalledTimes(1)
    api.connect.mockResolvedValue({ ok: true, id: 'feedc0de', label: 'MBP', state: 'online', reason: null, replacedHub: true })
    api.quietly({ ...NONE, hub: hub('online', null, { id: 'feedc0de' }) })
    press('connect-confirm-yes')
    await flush()
    expect(api.connect).toHaveBeenCalledTimes(2)
    expect(api.connect).toHaveBeenLastCalledWith({ address: 'mbp.example.ts.net', code: 'ABCDEFGHJK', replace: true })
    expect(text('connect-hub-name')).toBe('MBP')
    expect(text('connect-message')).toBe('Studio still lists this Mac until you remove it there.')
    // a note, not an error: not in the danger colour
    expect($('connect-message')?.classList.contains('connect-note')).toBe(true)
  })

  it('typing in the form after the refusal drops the offer, so Replace never sends what was typed before', async () => {
    const api = await refusedWith({ ok: false, reason: 'hub_exists' })
    api.quietly({ ...NONE, hub: hub('online', null, { label: 'Studio' }) })
    expect(shown('connect-replace')).toBe(true)
    type('connect-code', 'ZZZZZZZZZZ')
    await flush()
    expect(shown('connect-replace')).toBe(false)
    expect(shown('connect-confirm')).toBe(false)
    expect(api.connect).toHaveBeenCalledTimes(1)
  })

  it('typing while asked to confirm closes the question too', async () => {
    const api = await refusedWith({ ok: false, reason: 'hub_exists' })
    api.quietly({ ...NONE, hub: hub('online', null, { label: 'Studio' }) })
    press('connect-replace')
    await flush()
    expect(shown('connect-confirm')).toBe(true)
    type('connect-address', 'other.tail1234.ts.net')
    await flush()
    expect(shown('connect-confirm')).toBe(false)
    expect(shown('connect-replace')).toBe(false)
  })

  it('Keep sends nothing and shows what is connected', async () => {
    const api = await refusedWith({ ok: false, reason: 'hub_exists' })
    api.quietly({ ...NONE, hub: hub('online') })
    press('connect-replace')
    await flush()
    press('connect-confirm-no')
    await flush()
    expect(api.connect).toHaveBeenCalledTimes(1)
    expect(shown('connect-confirm')).toBe(false)
    expect(text('connect-hub-name')).toBe('MBP')
  })

  it('a saved connection that can’t be used is replaced the same way', async () => {
    const api = await refusedWith({ ok: false, reason: 'bad_file' }, { ...NONE, problem: 'not_json' })
    press('connect-replace')
    await flush()
    expect(text('connect-confirm-text')).toBe('This replaces the saved connection on this Mac.')
    press('connect-confirm-yes')
    await flush()
    expect(api.connect).toHaveBeenLastCalledWith({ address: 'mbp.example.ts.net', code: 'ABCDEFGHJK', replace: true })
  })

  it('is never offered for a newer Agent Inbox’s file, which is never written', async () => {
    await refusedWith({ ok: false, reason: 'newer_schema' })
    expect(shown('connect-replace')).toBe(false)
  })
})

// ── connected ───────────────────────────────────────────────────────────────

const STATUS: Array<[State, string | null, string]> = [
  ['online', null, 'Online'],
  [null, null, 'Checking…'],
  ['retrying', 'connecting', 'Connecting…'],
  ['retrying', 'stopped', 'Reconnecting…'],
  ['retrying', 'unreachable', 'Reconnecting… Can’t reach MBP.'],
  ['retrying', 'bad_certificate', 'Reconnecting… MBP’s HTTPS certificate isn’t valid.'],
  ['retrying', 'not_agent_inbox', 'Reconnecting… MBP isn’t sharing its Inbox. On MBP, check Settings → Macs → Let my other Macs use this Inbox.'],
  ['retrying', 'no_cli', 'Reconnecting… Tailscale isn’t installed on this Mac.'],
  ['retrying', 'failed', 'Reconnecting… Tailscale on this Mac can’t be read.'],
  ['retrying', 'not_running', 'Reconnecting… Tailscale isn’t running on this Mac, or it’s signed out.'],
  ['retrying', 'no_keychain', 'Reconnecting… This Mac’s Keychain isn’t available yet.'],
  ['retrying', 'something_new', 'Reconnecting…'],
  ['refused', 'refused', 'Not connected. MBP no longer accepts this Mac.'],
  ['refused', 'node_changed', 'Not connected. MBP’s address now belongs to another device.'],
  ['refused', 'secret_unreadable', 'Not connected. This Mac can’t read its key for MBP.'],
  ['refused', 'not_found', 'Not connected. MBP is no longer in your Tailscale network.'],
  ['refused', 'not_in_tailnet', 'Not connected. MBP is no longer in your Tailscale network.'],
  ['refused', 'duplicate_name', 'Not connected. More than one device now has MBP’s name.'],
  ['refused', 'not_your_device', 'Not connected. MBP is no longer signed in to Tailscale with your account.'],
  ['refused', 'tagged_device', 'Not connected. In Tailscale, MBP now belongs to a tag, not to your account.'],
  ['refused', 'tagged_self', 'Not connected. In Tailscale, this Mac now belongs to a tag, not to your account.'],
  ['refused', 'something_new', 'Not connected. MBP no longer accepts this Mac.'],
]

describe('with a Mac connected', () => {
  // #787 Task 7.3: Show all Inboxes beside Show its Inbox (picture 08: All primary, Show its Inbox outlined)
  const OPEN: Offer = { available: true, reason: null, macs: [] }
  const realPress = (id: string) => {
    if (!shown(id)) throw new Error(`realPress(): #${id} is not shown`)
    const el = $(id)!
    el.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    el.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true, cancelable: true }))
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }))
  }

  it('shows all Inboxes', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    draw(api, localDesk(), 'MacIntel', [], async () => OPEN)
    await flush()
    expect($('connect-all')?.textContent).toBe('Show all Inboxes')
    expect([...$('connect-all')!.parentElement!.children].map((el) => el.id)).toEqual(['connect-show', 'connect-all', 'connect-disconnect'])
    expect($('connect-all')?.classList.contains('connect-primary')).toBe(true)
    expect($('connect-show')?.classList.contains('connect-primary')).toBe(false)
    expect($<HTMLButtonElement>('connect-all')?.disabled).toBe(false)
    expect(text('connect-all-line')).toBe('')
    realPress('connect-all')
    await flush()
    expect(api.show).toHaveBeenCalledWith('all')
    expect(text('connect-message')).toBe('')
  })

  it('says All is on', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online', null, { label: 'studio' }), mode: 'all' } as View), localDesk(), 'MacIntel', [], async () => OPEN)
    await flush()
    expect(text('connect-all-line')).toBe('On now: all Inboxes, This Mac’s and studio’s together.')
  })

  it('disables it for a guest with the reason', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online', null, { scope: ['garden'] }) }), localDesk(), 'MacIntel', [], async () => ({ available: false, reason: 'guest', macs: [] }))
    await flush()
    expect($<HTMLButtonElement>('connect-all')?.disabled).toBe(true)
    expect(text('connect-all-line')).toBe('All is for your own Macs.')
    // a guest's pairing says so before All's status is read, too
    draw(connectBridge({ ...NONE, hub: hub('online', null, { guest: true }) }), localDesk(), 'MacIntel', [], async () => OPEN)
    await flush()
    expect($<HTMLButtonElement>('connect-all')?.disabled).toBe(true)
  })

  it('disables it when studio needs update', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online', null, { label: 'studio' }) })
    draw(api, localDesk(), 'MacIntel', [], async () => ({ available: false, reason: 'needs_update', macs: [] }))
    await flush()
    expect($<HTMLButtonElement>('connect-all')?.disabled).toBe(true)
    expect(text('connect-all-line')).toBe('studio needs update.')
    expect(shown('connect-update')).toBe(true)
  })

  // the proof: main still says 'all' after studio stops offering it, and Settings must not say "On now"
  it.each([
    ['needs_update', hub('online', null, { label: 'studio' }), 'studio needs update.'],
    ['refused', hub('refused', 'something_new', { label: 'studio' }), 'studio removed this Mac.'],
    ['guest', hub('online', null, { label: 'studio', guest: true }), 'All is for your own Macs.'],
  ] as const)('says why, not On now, when the mode is still all and studio is %s', async (reason, held, words) => {
    draw(connectBridge({ ...NONE, hub: held, mode: 'all' } as View), localDesk(), 'MacIntel', [], async () => ({ available: false, reason, macs: [] }))
    await flush()
    expect($<HTMLButtonElement>('connect-all')?.disabled).toBe(true)
    expect(text('connect-all-line')).toBe(words)
    expect(text('connect-all-line')).not.toMatch(/On now/)
  })

  it('keeps it off, with no words, until All’s status is read', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online') }), localDesk(), 'MacIntel', [], async () => null)
    await flush()
    expect($<HTMLButtonElement>('connect-all')?.disabled).toBe(true)
    expect(text('connect-all-line')).toBe('')
  })

  it('names the Mac and its status, with Show its Inbox and Disconnect, its address only in the title', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online') }))
    await flush()
    expect(shown('connect-form')).toBe(false)
    expect(shown('connect-open')).toBe(false)
    expect(text('connect-hub-name')).toBe('MBP')
    expect($('connect-hub-name')!.parentElement!.title).toBe('mbp.example.ts.net')
    expect(text('connect-hub-status')).toBe('Online')
    expect($('connect-show')?.textContent).toBe('Show its Inbox')
    expect($('connect-disconnect')?.textContent).toBe('Disconnect')
    expect(text('connect-hint')).toBe('')
  })

  it.each(STATUS)('state %s, reason %s: “%s”', async (state, reason, sentence) => {
    draw(connectBridge({ ...NONE, hub: hub(state, reason) }))
    await flush()
    expect(text('connect-hub-status')).toBe(sentence)
  })

  it('every refused reason the controller can give says how to pair again', async () => {
    draw(connectBridge({ ...NONE, hub: hub('refused', 'refused') }))
    await flush()
    expect(text('connect-pair-again')).toBe('To pair again: press Disconnect, then connect with a new code from MBP.')
  })

  it('says nothing about pairing again while online', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online') }))
    await flush()
    expect(shown('connect-pair-again')).toBe(false)
  })

  it('Show its Inbox asks main to put it on top', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    draw(api)
    await flush()
    press('connect-show')
    await flush()
    expect(api.show).toHaveBeenCalledWith(ID)
    expect(text('connect-message')).toBe('')
  })

  it.each([
    ['busy', 'MBP’s Inbox closed itself several times. Try again in a minute.'],
    ['not_found', 'That Mac isn’t connected any more.'],
    ['not_ready', 'MBP’s Inbox isn’t ready yet. Try again in a moment.'],
    ['not_owned', 'Another Agent Inbox viewer is running on this Mac, so this window can’t use another Mac’s Inbox. Quit it, then reopen Agent Inbox.'],
    ['destroyed', 'Agent Inbox couldn’t show it. Try again.'],
  ])('says why Show its Inbox did not (%s)', async (reason, sentence) => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.show.mockResolvedValue({ ok: false, reason })
    draw(api)
    await flush()
    press('connect-show')
    await flush()
    expect(text('connect-message')).toBe(sentence)
  })

  it('a sentence goes when what is shown changes', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.show.mockResolvedValueOnce({ ok: false, reason: 'busy' })
    draw(api)
    await flush()
    press('connect-show')
    await flush()
    expect(text('connect-message')).toBe('MBP’s Inbox closed itself several times. Try again in a minute.')
    // main says the hub is on top now
    api.set({ ...NONE, hub: hub('online'), showing: ID })
    await flush()
    expect(text('connect-message')).toBe('')
    expect($('connect-message')?.classList.contains('connect-note')).toBe(false)
  })

  it('a sentence goes when the hub’s state changes, and when Settings is opened again', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.show.mockResolvedValue({ ok: false, reason: 'not_ready' })
    draw(api)
    await flush()
    press('connect-show')
    await flush()
    expect(text('connect-message')).not.toBe('')
    api.set({ ...NONE, hub: hub('retrying', 'unreachable') })
    await flush()
    expect(text('connect-message')).toBe('')
    press('connect-show')
    await flush()
    expect(text('connect-message')).not.toBe('')
    await refreshConnectSettings()
    await flush()
    expect(text('connect-message')).toBe('')
  })

  it('a refusal stays while nothing changes, and goes when Settings is opened again', async () => {
    const api = await refusedWith({ ok: false, reason: 'unreachable' })
    api.set(NONE)
    await flush()
    expect(text('connect-message')).toBe(SENTENCES.unreachable)
    await refreshConnectSettings()
    await flush()
    expect(text('connect-message')).toBe('')
  })

  it('Disconnect asks inline first; Keep does nothing', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    draw(api)
    await flush()
    press('connect-disconnect')
    await flush()
    expect(text('connect-confirm-text')).toBe('This Mac stops using MBP’s Inbox. MBP keeps this Mac in its list until you remove it there.')
    expect($('connect-confirm-yes')?.textContent).toBe('Disconnect')
    expect($('connect-confirm-no')?.textContent).toBe('Keep')
    expect(document.activeElement).toBe($('connect-confirm-no'))
    press('connect-confirm-no')
    await flush()
    expect(api.forget).not.toHaveBeenCalled()
    expect(shown('connect-confirm')).toBe(false)
    expect(text('connect-hub-name')).toBe('MBP')
  })

  it('Disconnect, confirmed, forgets the Mac and shows the form again', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    let answer!: (value: Record<string, unknown>) => void
    api.forget.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    draw(api)
    await flush()
    press('connect-disconnect')
    await flush()
    press('connect-confirm-yes')
    await flush()
    expect(api.forget).toHaveBeenCalledWith(ID)
    expect(text('connect-busy')).toBe('Disconnecting…')
    for (const control of $('connect-settings')!.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) {
      expect(control.disabled, control.id).toBe(true)
    }
    api.quietly(NONE)
    answer({ ok: true })
    await flush()
    // with no Mac connected again, Connect to another Mac is back, the fields behind it
    expect(shown('connect-open')).toBe(true)
    expect(shown('connect-form')).toBe(false)
    expect(shown('connect-hub')).toBe(false)
    expect(text('connect-busy')).toBe('')
  })

  // what main answers then (test/remote-connect.test.ts): no hub, and the problem
  const UNSAVED: View = { ...NONE, hub: null, problem: 'forget_not_saved' }
  const UNSAVED_TEXT = 'This Mac has stopped using the other Mac’s Inbox, but couldn’t save that. Connecting a Mac will try again.'

  it('says plainly when a disconnect could not be saved, also after Settings is opened again', async () => {
    draw(connectBridge(UNSAVED))
    await flush()
    expect(text('connect-message')).toBe(UNSAVED_TEXT)
    // with no Mac connected again, Connect to another Mac is back, the fields behind it
    expect(shown('connect-open')).toBe(true)
    expect(shown('connect-form')).toBe(false)
    expect(shown('connect-hub')).toBe(false)
  })

  it('a disconnect whose save failed says that, not “couldn’t disconnect”', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.forget.mockImplementation(async () => {
      api.quietly(UNSAVED)
      return { ok: false, reason: 'failed' }
    })
    draw(api)
    await flush()
    press('connect-disconnect')
    await flush()
    press('connect-confirm-yes')
    await flush()
    expect(text('connect-message')).toBe(UNSAVED_TEXT)
    // with no Mac connected again, Connect to another Mac is back, the fields behind it
    expect(shown('connect-open')).toBe(true)
    expect(shown('connect-form')).toBe(false)
  })

  it('“a Mac is already connected” with no Mac stored is that same unsaved disconnect, with no Replace', async () => {
    await refusedWith({ ok: false, reason: 'hub_exists' }, UNSAVED)
    expect(text('connect-message')).toBe('This Mac still couldn’t save that it stopped using the other Mac’s Inbox. Try again in a moment.')
    expect(shown('connect-replace')).toBe(false)
  })

  it('says when a disconnect failed', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.forget.mockResolvedValue({ ok: false, reason: 'failed' })
    draw(api)
    await flush()
    press('connect-disconnect')
    await flush()
    press('connect-confirm-yes')
    await flush()
    expect(text('connect-message')).toBe('Agent Inbox couldn’t disconnect. Try again.')
  })
})

// ── a saved file with a problem, and no Mac ─────────────────────────────────

describe('a saved connection with a problem', () => {
  it.each(STORE_PROBLEMS.filter((problem) => problem !== 'forget_not_saved'))('“%s” is said in plain words above the form', async (problem) => {
    draw(connectBridge({ ...NONE, problem }))
    await flush()
    const message = text('connect-message')
    expect(message).not.toBe('')
    expect(message).not.toMatch(/undefined|null|_/)
  })

  it('a newer Agent Inbox’s file hides the form, since it is never written', async () => {
    draw(connectBridge({ ...NONE, problem: 'newer_schema' }))
    await flush()
    expect(text('connect-message')).toBe('A newer Agent Inbox saved this Mac’s connection. Update Agent Inbox on this Mac to change it.')
    expect(shown('connect-form')).toBe(false)
  })
})

// ── text, names and repeated changes ────────────────────────────────────────

describe('what it draws', () => {
  it('sets the label as text: a label holding markup stays text', async () => {
    const label = '<img src=x onerror="globalThis.pwned=1">'
    draw(connectBridge({ ...NONE, hub: hub('refused', 'refused', { label }) }))
    await flush()
    expect(text('connect-hub-name')).toBe(label)
    expect(text('connect-hub-status')).toBe(`Not connected. ${label} no longer accepts this Mac.`)
    expect($('connect-settings')?.querySelector('img')).toBeNull()
    expect((globalThis as Record<string, unknown>).pwned).toBeUndefined()
  })

  it('gives every control a real element and a name', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    draw(api)
    await flush()
    press('connect-disconnect')
    await flush()
    api.quietly(NONE)
    api.set(NONE)
    await flush()
    const section = $('connect-settings')!
    for (const button of section.querySelectorAll('button')) {
      expect(button.tagName).toBe('BUTTON')
      expect(button.textContent?.trim(), button.id).not.toBe('')
      expect(button.getAttribute('type'), button.id).toMatch(/^(button|submit)$/)
    }
    for (const input of section.querySelectorAll('input')) {
      expect(section.querySelector(`label[for="${input.id}"]`)?.textContent?.trim(), input.id).not.toBe('')
    }
    expect(section.querySelectorAll('[role="button"], div[onclick], span[onclick]').length).toBe(0)
  })

  it('draws once however often main says something changed', async () => {
    const api = connectBridge()
    draw(api)
    await flush()
    for (let i = 0; i < 4; i += 1) api.set(i % 2 ? { ...NONE, hub: hub('online') } : NONE)
    await flush()
    api.set({ ...NONE, hub: hub('online') })
    await flush()
    expect(document.querySelectorAll('#connect-settings').length).toBe(1)
    const section = $('connect-settings')!
    expect(section.querySelectorAll('h3').length).toBe(0)
    expect(section.querySelectorAll('#connect-open').length).toBe(1)
    // the connect form, and (#617 PR 4b) the Open desk command's
    expect(section.querySelectorAll('form').length).toBe(2)
    expect(section.querySelectorAll('#connect-form, #connect-desk-form').length).toBe(2)
    expect(section.querySelectorAll('#connect-show').length).toBe(1)
    expect(api.onChange).toHaveBeenCalledTimes(1)
    expect(text('connect-hub-status')).toBe('Online')
  })

  it('keeps what was typed when main says something changed', async () => {
    const api = connectBridge()
    draw(api)
    await flush()
    type('connect-address', 'mbp.example.ts.net')
    type('connect-code', 'ABCD')
    const before = $('connect-address')
    api.set(NONE)
    await flush()
    expect($('connect-address')).toBe(before)
    expect($<HTMLInputElement>('connect-address')?.value).toBe('mbp.example.ts.net')
    expect($<HTMLInputElement>('connect-code')?.value).toBe('ABCD')
  })

  it('paints the newest answer when two reads cross', async () => {
    const api = connectBridge()
    const answers: Array<(value: View) => void> = []
    api.view.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    draw(api)
    await flush()
    api.set(NONE)
    await flush()
    expect(answers.length).toBe(2)
    answers[1]!({ ...NONE, hub: hub('online') })
    await flush()
    answers[0]!(NONE)
    await flush()
    expect(text('connect-hub-name')).toBe('MBP')
  })
})

// ── the Open desk command (#617 PR 4b) ──────────────────────────────────────

describe('the Open desk command', () => {
  const COMMAND = 'ssh -t studio {attach}'
  const saveDesk = () => $('connect-desk-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  const deskValue = () => $<HTMLInputElement>('connect-desk-command')!.value

  it('is drawn only while a Mac is connected, under its controls', async () => {
    const api = connectBridge()
    draw(api)
    await flush()
    expect(shown('connect-desk')).toBe(false)
    api.set({ ...NONE, hub: hub('online') })
    await flush()
    expect(shown('connect-desk')).toBe(true)
    expect($('connect-hub')!.lastElementChild).toBe($('connect-desk'))
    api.set({ ...NONE, hub: hub('refused', 'refused') })
    await flush()
    expect(shown('connect-desk')).toBe(true)
  })

  it('with none saved: behind Open desk command, the sentence with the label, the example, an empty field, Save and no Remove', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online') }))
    await flush()
    const block = $('connect-desk')!
    const open = block.querySelector('details')!
    expect(open.open).toBe(false)
    expect(open.querySelector('summary')?.textContent).toBe('Open desk command')
    expect(block.querySelector('h4')).toBeNull()
    open.open = true
    expect(text('connect-desk-help')).toBe('What this Mac runs in your terminal to open a session’s desk on MBP: {desk} stands for the desk’s name, {attach} for the whole tmux attach command.')
    expect(text('connect-desk-example')).toBe('For example: ssh -t my-mac {attach}')
    expect(deskValue()).toBe('')
    expect(shown('connect-desk-save')).toBe(true)
    expect(shown('connect-desk-remove')).toBe(false)
    expect(shown('connect-desk-saved')).toBe(false)
    expect(shown('connect-desk-message')).toBe(false)
    expect(block.querySelector('label')?.htmlFor).toBe('connect-desk-command')
  })

  it('with one saved: it is in the field, Remove shows, and one line says where Open desk appears', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online', null, { deskCommand: COMMAND }) }))
    await flush()
    expect(deskValue()).toBe(COMMAND)
    expect(shown('connect-desk-remove')).toBe(true)
    expect(text('connect-desk-saved')).toBe('Open desk appears on each session in MBP’s Inbox.')
  })

  it('Save proposes exactly { id, command } to main, which asks in its own dialog; a save shows as saved', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.setDeskCommand.mockImplementation(async (input) => {
      api.quietly({ ...NONE, hub: hub('online', null, { deskCommand: input.command }) })
      return { ok: true }
    })
    draw(api)
    await flush()
    type('connect-desk-command', COMMAND)
    saveDesk()
    await flush()
    expect(api.setDeskCommand.mock.calls).toEqual([[{ id: ID, command: COMMAND }]])
    expect(deskValue()).toBe(COMMAND)
    expect(text('connect-desk-saved')).toBe('Open desk appears on each session in MBP’s Inbox.')
    expect(shown('connect-desk-message')).toBe(false)
  })

  it('cancelled in the dialog: says nothing and keeps what was typed', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.setDeskCommand.mockResolvedValue({ ok: false, reason: 'cancelled' })
    draw(api)
    await flush()
    type('connect-desk-command', 'mydesk studio {desk}')
    saveDesk()
    await flush()
    expect(deskValue()).toBe('mydesk studio {desk}')
    expect(shown('connect-desk-message')).toBe(false)
    expect(shown('connect-desk-saved')).toBe(false)
  })

  it.each([
    ['bad_command', 'Use one line of plain characters that contains {desk} or {attach}, and no other braces.'],
    ['busy', 'Answer the question that is already open first.'],
    ['not_found', FALLBACK],
    ['write_failed', FALLBACK],
    ['failed', FALLBACK],
  ])('a refusal %s says its sentence and keeps what was typed', async (reason, sentence) => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.setDeskCommand.mockResolvedValue({ ok: false, reason })
    draw(api)
    await flush()
    type('connect-desk-command', 'ssh {host} {attach}')
    saveDesk()
    await flush()
    expect(text('connect-desk-message')).toBe(sentence)
    expect(deskValue()).toBe('ssh {host} {attach}')
  })

  it('Remove sends an empty command, and the field empties once main says it is gone', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online', null, { deskCommand: COMMAND }) })
    api.setDeskCommand.mockImplementation(async () => {
      api.quietly({ ...NONE, hub: hub('online', null, { deskCommand: null }) })
      return { ok: true }
    })
    draw(api)
    await flush()
    press('connect-desk-remove')
    await flush()
    expect(api.setDeskCommand.mock.calls).toEqual([[{ id: ID, command: '' }]])
    expect(deskValue()).toBe('')
    expect(shown('connect-desk-remove')).toBe(false)
    expect(shown('connect-desk-saved')).toBe(false)
  })

  it('disables its controls while main asks, and a change from main never replaces what is being typed', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online', null, { deskCommand: COMMAND }) })
    let release!: (value: Record<string, unknown>) => void
    api.setDeskCommand.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    draw(api)
    await flush()
    type('connect-desk-command', 'mydesk studio {desk}')
    api.set({ ...NONE, hub: hub('retrying', 'unreachable', { deskCommand: COMMAND }) })
    await flush()
    expect(deskValue()).toBe('mydesk studio {desk}')
    saveDesk()
    await flush()
    expect([$<HTMLInputElement>('connect-desk-command')!.disabled, $<HTMLButtonElement>('connect-desk-save')!.disabled, $<HTMLButtonElement>('connect-desk-remove')!.disabled])
      .toEqual([true, true, true])
    release({ ok: false, reason: 'cancelled' })
    await flush()
    expect([$<HTMLInputElement>('connect-desk-command')!.disabled, $<HTMLButtonElement>('connect-desk-save')!.disabled]).toEqual([false, false])
    expect(deskValue()).toBe('mydesk studio {desk}')
  })

  it('sets the label and the command as text', async () => {
    const hostile = '<img src=x onerror=alert(1)>'
    draw(connectBridge({ ...NONE, hub: hub('online', null, { label: hostile, deskCommand: `${hostile} {desk}` }) }))
    await flush()
    expect($('connect-desk')!.querySelector('img')).toBeNull()
    expect(text('connect-desk-saved')).toBe(`Open desk appears on each session in ${hostile}’s Inbox.`)
    expect(deskValue()).toBe(`${hostile} {desk}`)
  })
})

// ── the other Mac's update (#637) ───────────────────────────────────────────

describe('the other Mac’s update', () => {
  const READY = { ok: true, phase: 'idle', version: '2.14.1', status: 'available', newer: '2.15.0', canStart: true, reason: null }
  const answer = (extra: Record<string, unknown>) => ({ ...UP_TO_DATE, ...extra })

  it('is drawn only while a Mac is connected, between its controls and Open desk', async () => {
    const api = connectBridge()
    draw(api)
    await flush()
    expect(shown('connect-update')).toBe(false)
    expect(api.hubUpdate).not.toHaveBeenCalled()
    api.set({ ...NONE, hub: hub('online') })
    await flush()
    expect(shown('connect-update')).toBe(true)
    expect($('connect-update')!.nextElementSibling).toBe($('connect-desk'))
    expect(api.hubUpdate).toHaveBeenCalledWith(ID)
  })

  it('shows the other Mac’s version, and Update <label> when its update controller verified a newer release', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.hubUpdate.mockResolvedValue(READY)
    draw(api)
    await flush()
    // the drawn line: "MBP runs 2.14.1 · Update"
    expect(text('connect-update-line')).toBe('MBP runs 2.14.1 · Update')
    expect(text('connect-update-status')).toBe('')
    expect(text('connect-update-start')).toBe('Update')
    expect($('connect-update-start')?.getAttribute('aria-label')).toBe('Update MBP')
  })

  it('says nothing while nothing newer is verified there', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online') }))
    await flush()
    expect(text('connect-update-line')).toBe('')
    expect(shown('connect-update-start')).toBe(false)
  })

  // every reason word electron/hub-update.d.cts declares has its own sentence
  const hubUpdateTypes = readFileSync(join(ROOT, 'electron', 'hub-update.d.cts'), 'utf8')
  const REASONS = [...(/reason: ('[a-z_]+'(?: \| '[a-z_]+')*) \| null/.exec(hubUpdateTypes)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
  it.each([
    ['setup_running', 'MBP is setting up agents. Try again when that is done.'],
    ['installing', 'MBP is already installing an update.'],
    ['not_here', 'Agent Inbox on MBP can’t install updates by itself. Update it on MBP.'],
    ['nothing_newer', 'MBP has no newer version to install.'],
    ['busy', 'MBP is busy with an update step. Try again in a moment.'],
    ['not_ready', 'MBP isn’t ready yet. Try again in a moment.'],
  ])('says why it cannot start: %s', async (reason, sentence) => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.hubUpdate.mockResolvedValue(answer({ status: 'available', newer: '2.15.0', reason }))
    draw(api)
    await flush()
    expect(text('connect-update-status')).toBe(sentence)
    expect(shown('connect-update-start')).toBe(false)
  })
  it('has a sentence for every phase electron/hub-update.d.cts declares, except the two with nothing to say', async () => {
    const phases = [...(/export type HubUpdatePhase = ([^\n]+)/.exec(hubUpdateTypes)?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
    expect(phases).toContain('refused')
    for (const phase of phases.filter((one) => !['idle', 'offline'].includes(one))) {
      const api = connectBridge({ ...NONE, hub: hub('online') })
      api.hubUpdate.mockResolvedValue(answer({ phase, status: null, reason: null }))
      draw(api)
      await flush()
      expect(text('connect-update-status'), phase).not.toBe('')
    }
  })
  it('has a sentence for every reason word the controller declares', () => {
    expect(REASONS.sort()).toEqual(['busy', 'installing', 'not_here', 'not_ready', 'nothing_newer', 'setup_running'])
  })

  it.each([
    ['restarting', answer({ phase: 'restarting', status: null, reason: null }), 'Agent Inbox on MBP is restarting…', false],
    ['done', answer({ phase: 'done', version: '2.15.0' }), 'MBP now runs Agent Inbox 2.15.0.', false],
    ['failed', answer({ phase: 'failed', status: 'failed', newer: '2.15.0', canStart: true, reason: null }), 'The update didn’t finish: MBP still runs 2.14.1. Open Settings → Updates on MBP to see why.', true],
    ['not_back', answer({ phase: 'not_back', status: null, reason: null }), 'MBP hasn’t come back since the update started. Check that Mac: Agent Inbox may need to be opened there.', false],
    ['old_hub', answer({ phase: 'old_hub', status: null, reason: null }), 'MBP runs an older Agent Inbox that can’t be updated from here. Update it once on MBP itself, with Check for Updates… in its Agent Inbox menu.', false],
    ['refused', answer({ phase: 'refused', status: null, reason: null }), 'MBP didn’t accept this Mac’s request. Check that this Mac is still listed under Settings → Macs on MBP.', false],
    ['unreadable', answer({ phase: 'unreadable', status: null, reason: null }), 'Agent Inbox couldn’t read MBP’s updates.', false],
    ['offline', answer({ phase: 'offline', status: null, reason: null }), '', false],
    ['updating, downloading', answer({ phase: 'updating', status: 'downloading', newer: '2.15.0', reason: 'installing' }), 'MBP is downloading the update…', false],
    ['updating, installing', answer({ phase: 'updating', status: 'installing', newer: '2.15.0', reason: 'installing' }), 'MBP is installing the update. Its Agent Inbox restarts when it is done…', false],
  ])('follows an update: %s', async (_name, given, sentence, offered) => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.hubUpdate.mockResolvedValue(given)
    draw(api)
    await flush()
    expect(text('connect-update-status')).toBe(sentence)
    expect(shown('connect-update-start')).toBe(offered)
  })

  it('Update <label> sends only the Mac’s id, says it is asking meanwhile, then follows the update every few seconds', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.hubUpdate.mockResolvedValue(READY)
    let release!: (value: Record<string, unknown>) => void
    api.updateHub.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    draw(api)
    await flush()
    press('connect-update-start')
    await flush()
    expect(api.updateHub.mock.calls).toEqual([[ID]])
    expect(text('connect-update-status')).toBe('Asking MBP to update…')
    expect($<HTMLButtonElement>('connect-update-start')!.disabled).toBe(true)
    // a second press while it asks sends nothing more
    $('connect-update-start')!.click()
    api.hubUpdate.mockResolvedValue(answer({ phase: 'updating', status: 'downloading', newer: '2.15.0', reason: 'installing' }))
    release({ ok: true })
    await flush()
    expect(api.updateHub).toHaveBeenCalledTimes(1)
    expect(text('connect-update-status')).toBe('MBP is downloading the update…')
    expect(shown('connect-update-start')).toBe(false)
    expect(scheduled.map((entry) => entry.ms)).toEqual([5_000])
    // the hub restarts: the next read says so, and another read is scheduled
    api.hubUpdate.mockResolvedValue(answer({ phase: 'restarting', status: null, reason: null }))
    scheduled.shift()!.fn()
    await flush()
    expect(text('connect-update-status')).toBe('Agent Inbox on MBP is restarting…')
    expect(scheduled).toHaveLength(1)
    // back on the new version: nothing more is scheduled
    api.hubUpdate.mockResolvedValue(answer({ phase: 'done', version: '2.15.0' }))
    scheduled.shift()!.fn()
    await flush()
    expect(text('connect-update-status')).toBe('MBP now runs Agent Inbox 2.15.0.')
    expect(text('connect-update-version')).toBe('')
    expect(scheduled).toEqual([])
  })

  it.each([
    ['setup_running', 'MBP is setting up agents. Try again when that is done.'],
    ['offline', 'MBP isn’t online.'],
    ['refused', 'MBP didn’t accept this Mac’s request. Check that this Mac is still listed under Settings → Macs on MBP.'],
    ['failed', 'Agent Inbox couldn’t ask MBP to update. Try again.'],
  ])('a refused start says why: %s', async (reason, sentence) => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    api.hubUpdate.mockResolvedValue(READY)
    api.updateHub.mockResolvedValue({ ok: false, reason })
    draw(api)
    await flush()
    press('connect-update-start')
    await flush()
    expect(text('connect-update-status')).toBe(sentence)
    // gone when Settings opens again
    await refreshConnectSettings()
    await flush()
    expect(text('connect-update-line')).toBe('MBP runs 2.14.1 · Update')
  })

  it('draws nothing of it with a bridge that has no hubUpdate', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online') })
    Reflect.deleteProperty(api, 'hubUpdate')
    draw(api)
    await flush()
    expect(shown('connect-update')).toBe(false)
  })

  it('sets the other Mac’s label as text', async () => {
    const hostile = '<img src=x onerror=alert(1)>'
    const api = connectBridge({ ...NONE, hub: hub('online', null, { label: hostile }) })
    api.hubUpdate.mockResolvedValue(READY)
    draw(api)
    await flush()
    expect($('connect-update')!.querySelector('img')).toBeNull()
    expect($('connect-update-start')?.getAttribute('aria-label')).toBe(`Update ${hostile}`)
    expect(text('connect-update-line')).toBe(`${hostile} runs 2.14.1 · Update`)
  })
})

// ── the code rule, against the controller's ─────────────────────────────────

describe('the code check on this side', () => {
  it('agrees with the controller’s normaliseCode over many inputs', () => {
    const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz -/_.é\t'
    let seed = 7
    const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed }
    const inputs: unknown[] = ['', ' ', 'ABCDEFGHJK', 'abcd-efgh-jk', 'ABCDE FGHJK', 'IIIIIOOOOO', 'llllloooo0', 'ABCDEFGHJU', null, 42, undefined]
    for (let i = 0; i < 3000; i += 1) {
      const length = next() % 16
      let value = ''
      for (let j = 0; j < length; j += 1) value += alphabet[next() % alphabet.length]
      inputs.push(value)
    }
    for (const input of inputs) expect(normaliseCode(input), JSON.stringify(input)).toBe(remoteConnect.normaliseCode(input))
  })
})

// ── in the app ──────────────────────────────────────────────────────────────

describe('in Settings, in the app', () => {
  useDomTest()
  let db: Database.Database | null = null
  afterEach(() => {
    db?.close()
    db = null
    Reflect.deleteProperty(window, 'agentInboxConnect')
    Reflect.deleteProperty(window, 'agentInboxDesk')
  })

  it('is drawn in this Mac’s own window, and asked again when Settings opens', async () => {
    const api = connectBridge()
    Object.defineProperty(window, 'agentInboxConnect', { configurable: true, value: api })
    Object.defineProperty(window, 'agentInboxDesk', { configurable: true, value: localDesk() })
    db = freshDb()
    await bootApp(db)
    expect(document.querySelectorAll('#setup #connect-settings').length).toBe(1)
    const calls = api.view.mock.calls.length
    click(document.getElementById('gear'))
    await settle()
    expect(api.view.mock.calls.length).toBe(calls + 1)
    expect(document.querySelectorAll('#connect-settings').length).toBe(1)
  })

  it('is not drawn in a browser', async () => {
    db = freshDb()
    await bootApp(db)
    expect(document.getElementById('connect-settings')).toBeNull()
  })
})

// #701 slice 5: a hub that shares some of its projects with this Mac, its guest
describe('a hub that shares projects with this Mac', () => {
  it('says what it shares and what this Mac may do, and offers no update and no Open desk', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online', null, { scope: ['garden'] }) })
    draw(api)
    await flush()
    expect(text('connect-guest')).toBe('MBP shares garden with you. You can read it and answer its asks.')
    expect(shown('connect-update')).toBe(false)
    expect(shown('connect-desk')).toBe(false)
    expect(api.hubUpdate).not.toHaveBeenCalled()
    expect(shown('connect-show')).toBe(true)
    expect(shown('connect-disconnect')).toBe(true)
  })

  it('names several projects, and says when nothing is shared right now', async () => {
    const api = connectBridge({ ...NONE, hub: hub('online', null, { scope: ['garden', 'kitchen'] }) })
    draw(api)
    await flush()
    expect(text('connect-guest')).toBe('MBP shares garden and kitchen with you. You can read them and answer their asks.')
    api.set({ ...NONE, hub: hub('online', null, { scope: [] }) })
    await flush()
    expect(text('connect-guest')).toBe('MBP shares nothing with you right now.')
  })

  // before the hub's first online answer there is no scope, but the stored pairing already says guest
  it('offers no update and no Open desk for a guest pairing whose list is not known yet', async () => {
    const api = connectBridge({ ...NONE, hub: hub('retrying', 'connecting', { scope: null, guest: true }) })
    draw(api)
    await flush()
    expect(shown('connect-update')).toBe(false)
    expect(shown('connect-desk')).toBe(false)
    expect(api.hubUpdate).not.toHaveBeenCalled()
  })

  it('says nothing of the kind for a full-access connection', async () => {
    draw(connectBridge({ ...NONE, hub: hub('online') }))
    await flush()
    expect(text('connect-guest')).toBe('')
    expect(shown('connect-desk')).toBe(true)
    expect(shown('connect-update')).toBe(true)
  })
})

// Task 4.2 (shared project): on the friend's Mac, which of its projects joins each project the owner opened to its
// agents. Main writes the join and leaves it (electron/shared-asks-watch.cjs).
describe('a shared project on the friend\u2019s Mac: which project joins', () => {
  const GUEST = (extra: Partial<Hub> = {}) => hub('online', null, { scope: ['garden', 'kitchen'], agents: ['garden'], ownerName: 'Sam', guest: true, ...extra })
  const LOCAL = ['garden', 'shed', '@sessions', 'garden']
  const choices = () => [...document.querySelectorAll<HTMLSelectElement>('#connect-join select')].filter((el) => shown(el.id))
  const options = (select: HTMLSelectElement) => [...select.options].map((option) => option.textContent)
  /** What a person does with a select: picks an option, which fires change. */
  const choose = (select: HTMLSelectElement | undefined, value: string) => {
    if (!select || !shown(select.id) || select.disabled) throw new Error('choose(): the choice is not there to use')
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  const joinText = () => (shown('connect-join') ? $('connect-join')!.textContent ?? '' : '')
  /** Away from a joined project the choice asks first (PR 4, F3): answers Leave. */
  const confirmLeave = async (index = 0) => {
    await flush()
    press(`connect-join-${index}-leave`)
  }

  it('adds nothing with no Mac connected, a full-access Mac, or a guest\u2019s hub that opened nothing to its agents', async () => {
    for (const view of [NONE, { ...NONE, hub: hub('online') }, { ...NONE, hub: GUEST({ agents: [] }) }, { ...NONE, hub: hub('retrying', 'connecting', { scope: null, guest: true }) }]) {
      document.body.replaceChildren()
      draw(connectBridge(view), localDesk(), 'MacIntel', LOCAL)
      await flush()
      expect(shown('connect-join'), JSON.stringify(view.hub)).toBe(false)
      expect(document.querySelectorAll('#connect-settings select')).toHaveLength(0)
    }
  })

  it('gives each project its agents may work in one choice, starting on Don\u2019t join, with the same name marked suggested', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST() })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    const [garden, ...rest] = choices()
    expect(rest).toEqual([])
    expect(garden!.value).toBe('')
    // this Mac's own projects, once each, never an `@` one
    expect(options(garden!)).toEqual(['Don’t join', 'garden (suggested)', 'shed'])
    const row = garden!.closest('.connect-join-project')!
    expect(row.querySelector('.settings-row-label')?.textContent).toBe('garden')
    expect(row.querySelector('.settings-row-hint')?.textContent).toBe('Your project that joins it')
    expect(garden!.getAttribute('aria-label')).toBe('Your project that joins garden')
    // PR 4 pictures: before joining, the note says what joining does
    expect(row.querySelector('.connect-join-note')?.textContent).toBe('Once you join, your agents’ questions and plans in this project go to Sam’s Mac. It must be on, and this app open.')
    expect(api.joinProject).not.toHaveBeenCalled()
    // joined, it says what is so
    choose(choices()[0], 'shed')
    await flush()
    expect(document.querySelector('#connect-join .connect-join-note')?.textContent).toBe('Your agents’ questions and plans in this project go to Sam’s Mac. It must be on, and this app open.')
  })

  it('choosing a project joins it through main, with the hub\u2019s id', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST() })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'shed')
    await flush()
    expect(api.joinProject).toHaveBeenCalledWith(ID, 'shed', 'garden')
    expect(api.leaveProject).not.toHaveBeenCalled()
    expect(choices()[0]!.value).toBe('shed')
    // chosen, nothing is suggested any more
    expect(options(choices()[0]!)).toEqual(['Don’t join', 'garden', 'shed'])
  })

  it('Don\u2019t join on a joined project leaves it; when the other Mac wasn\u2019t told, it says so', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    expect(choices()[0]!.value).toBe('shed')
    choose(choices()[0], '')
    await confirmLeave()
    await flush()
    expect(api.leaveProject).toHaveBeenCalledWith('shed')
    expect(api.joinProject).not.toHaveBeenCalled()
    expect(choices()[0]!.value).toBe('')
    expect(document.querySelector('#connect-join .connect-join-message')).toBeNull()
    // again, with the post not landing
    choose(choices()[0], 'shed')
    await flush()
    api.leaveProject.mockImplementationOnce(async (project: string) => {
      api.quietly({ ...NONE, hub: GUEST(), joins: [] })
      return { ok: true, posted: project === 'nothing' }
    })
    choose(choices()[0], '')
    await confirmLeave()
    await flush()
    const said = document.querySelector('#connect-join .connect-join-message')
    expect(said?.textContent).toBe('Left here. Sam’s Mac wasn’t told; its open questions stay until it’s back.')
    expect(said?.getAttribute('role')).toBe('status')
  })

  it('choosing another project leaves the one joined first, then joins', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'garden')
    await confirmLeave()
    await flush()
    expect(api.leaveProject.mock.invocationCallOrder[0]!).toBeLessThan(api.joinProject.mock.invocationCallOrder[0]!)
    expect(api.leaveProject).toHaveBeenCalledWith('shed')
    expect(api.joinProject).toHaveBeenCalledWith(ID, 'garden', 'garden')
    expect(choices()[0]!.value).toBe('garden')
  })

  it('a refused join says why, and the choice shows what main holds', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST() })
    api.joinProject.mockImplementationOnce(async () => ({ ok: false, reason: 'not_shared' }))
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'garden')
    await flush()
    expect(choices()[0]!.value).toBe('')
    expect(document.querySelector('#connect-join .connect-join-message')?.textContent).toBe('Sam hasn’t let your agents work in garden.')
  })

  it('a leave main refuses joins nothing and says so; one already gone here goes on to join', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    api.leaveProject.mockImplementationOnce(async () => ({ ok: false, reason: 'unavailable' }))
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'garden')
    await confirmLeave()
    await flush()
    expect(api.joinProject).not.toHaveBeenCalled()
    expect(choices()[0]!.value).toBe('shed')
    expect(document.querySelector('#connect-join .connect-join-message')?.textContent).toBe('Couldn’t leave. Try again.')
    api.leaveProject.mockImplementationOnce(async () => {
      api.quietly({ ...NONE, hub: GUEST(), joins: [] })
      return { ok: false, reason: 'not_joined' }
    })
    choose(choices()[0], 'garden')
    await confirmLeave()
    await flush()
    expect(api.joinProject).toHaveBeenCalledWith(ID, 'garden', 'garden')
    expect(choices()[0]!.value).toBe('garden')
  })

  it('while the hub isn\u2019t online, only Don\u2019t join can be chosen, so switching never leaves nothing joined', async () => {
    const view = (state: State) => ({ ...NONE, hub: GUEST({ state, reason: state === 'online' ? null : 'connecting' }), joins: [{ project: 'shed', hubProject: 'garden' }] })
    const api = connectBridge(view('retrying'))
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    const select = choices()[0]!
    expect(select.disabled).toBe(false)
    expect([...select.options].map((option) => [option.value, option.disabled])).toEqual([['', false], ['garden', true], ['shed', true]])
    choose(select, '')
    await confirmLeave()
    await flush()
    expect(api.leaveProject).toHaveBeenCalledWith('shed')
    expect(api.joinProject).not.toHaveBeenCalled()
    // back online, the projects are on offer again
    api.set({ ...view('online'), joins: [] })
    await flush()
    expect([...choices()[0]!.options].map((option) => option.disabled)).toEqual([false, false, false])
  })

  it.each([
    ['joined', 'shed already joins a shared project.'],
    ['taken', 'Another of your projects already joins this one.'],
    ['changed', 'The connection changed. Pick again.'],
  ])('a join refused as %s says what to do instead of trying again', async (reason, words) => {
    const api = connectBridge({ ...NONE, hub: GUEST() })
    api.joinProject.mockImplementationOnce(async () => ({ ok: false, reason }))
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'shed')
    await flush()
    expect(document.querySelector('#connect-join .connect-join-message')?.textContent).toBe(words)
  })

  it('a project already joined to another of the hub\u2019s projects can\u2019t be chosen twice', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST({ agents: ['garden', 'kitchen'] }), joins: [{ project: 'shed', hubProject: 'kitchen' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    const [garden, kitchen] = choices()
    expect([...garden!.options].map((option) => [option.value, option.disabled])).toEqual([['', false], ['garden', false], ['shed', true]])
    expect(kitchen!.value).toBe('shed')
  })

  it('a project joined there that is no longer open to its agents still shows, so it can be left', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST({ agents: [] }), joins: [{ project: 'shed', hubProject: 'kitchen' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    expect(choices().map((select) => select.value)).toEqual(['shed'])
    choose(choices()[0], '')
    await confirmLeave()
    await flush()
    expect(api.leaveProject).toHaveBeenCalledWith('shed')
  })

  it('an older hub that says nothing of agents: one line to update it, and no choice', async () => {
    draw(connectBridge({ ...NONE, hub: GUEST({ agents: null }) }), localDesk(), 'MacIntel', LOCAL)
    await flush()
    expect(choices()).toEqual([])
    expect(joinText()).toBe('Update Agent Inbox on MBP to let your agents join.')
  })

  it('with no owner\u2019s name, says the owner', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST({ ownerName: null }), joins: [{ project: 'shed', hubProject: 'garden' }] })
    api.leaveProject.mockImplementationOnce(async () => ({ ok: true, posted: false }))
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    expect(document.querySelector('#connect-join .connect-join-note')?.textContent).toBe('Your agents’ questions and plans in this project go to the owner’s Mac. It must be on, and this app open.')
    choose(choices()[0], '')
    await confirmLeave()
    await flush()
    expect(document.querySelector('#connect-join .connect-join-message')?.textContent).toBe('Left here. The owner’s Mac wasn’t told; its open questions stay until it’s back.')
  })

  // PR 4 final review, F2: the real limit, said where the choice is made
  const PLANS = (local: string) => `Plans already in ${local} stay on this Mac, and your agents can’t update them after you join.`
  const plansLine = () => document.querySelector('#connect-join .connect-join-plans')?.textContent ?? null

  it('says plans already in the suggested or chosen project stay on this Mac, and says nothing under Don’t join', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST() })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    // suggested
    expect(plansLine()).toBe(PLANS('garden'))
    const row = choices()[0]!.closest('.connect-join-project')!
    expect([...row.querySelectorAll('p')].map((p) => p.className)).toEqual(['setup-hint connect-join-note', 'setup-hint connect-join-plans'])
    // chosen and joined
    choose(choices()[0], 'shed')
    await flush()
    expect(plansLine()).toBe('Plans made in shed before you joined stay on this Mac, and your agents can’t update them.')
    // nothing chosen and nothing suggested
    document.body.replaceChildren()
    draw(connectBridge({ ...NONE, hub: GUEST() }), localDesk(), 'MacIntel', ['shed'])
    await flush()
    expect(choices()[0]!.value).toBe('')
    expect(plansLine()).toBeNull()
  })

  // PR 4 final review, F3: leaving closes that person's open questions on the hub, so it asks first
  const confirmText = () => document.querySelector('#connect-join .remote-confirm')?.textContent ?? null
  const LEAVE_WORDS = 'Leave garden? Your agents’ open questions there close.'

  it('Don’t join on a joined project asks first; Stay puts the choice back and sends nothing', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], '')
    await flush()
    expect(document.querySelector('#connect-join .remote-confirm p')?.textContent).toBe(LEAVE_WORDS)
    expect([...document.querySelectorAll<HTMLButtonElement>('#connect-join .remote-confirm button')].map((b) => b.textContent)).toEqual(['Leave', 'Stay'])
    expect(document.activeElement?.id).toBe('connect-join-0-stay')
    // no plans line under Don't join
    expect(plansLine()).toBeNull()
    expect(api.leaveProject).not.toHaveBeenCalled()
    press('connect-join-0-stay')
    await flush()
    expect(confirmText()).toBeNull()
    expect(choices()[0]!.value).toBe('shed')
    expect(document.activeElement).toBe(choices()[0])
    expect(api.leaveProject).not.toHaveBeenCalled()
    expect(api.joinProject).not.toHaveBeenCalled()
  })

  it('choosing another project from a joined one asks first; Leave leaves, then joins', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'garden')
    await flush()
    expect(document.querySelector('#connect-join .remote-confirm p')?.textContent).toBe(LEAVE_WORDS)
    expect(api.leaveProject).not.toHaveBeenCalled()
    press('connect-join-0-leave')
    await flush()
    expect(api.leaveProject).toHaveBeenCalledWith('shed')
    expect(api.joinProject).toHaveBeenCalledWith(ID, 'garden', 'garden')
    expect(confirmText()).toBeNull()
    expect(choices()[0]!.value).toBe('garden')
  })

  it('a repaint while it asks keeps the question and the choice, and sends nothing', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], '')
    await flush()
    api.set({ ...NONE, hub: GUEST({ ownerName: 'Sam' }), joins: [{ project: 'shed', hubProject: 'garden' }] })
    await flush()
    api.set({ ...NONE, hub: GUEST({ agents: ['garden', 'kitchen'] }), joins: [{ project: 'shed', hubProject: 'garden' }] })
    await flush()
    expect(document.querySelector('#connect-join .remote-confirm p')?.textContent).toBe(LEAVE_WORDS)
    expect(choices()[0]!.value).toBe('')
    expect(api.leaveProject).not.toHaveBeenCalled()
    expect(api.joinProject).not.toHaveBeenCalled()
    press('connect-join-0-leave')
    await flush()
    expect(api.leaveProject).toHaveBeenCalledWith('shed')
    expect(api.joinProject).not.toHaveBeenCalled()
  })

  // PR 4 re-review, Minor B: while leave-and-join runs, the disabled choice shows what the person chose
  it('after Leave, the choice shows the project chosen while main leaves and joins', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    let release: () => void = () => {}
    api.leaveProject.mockImplementationOnce(async (project: string) => {
      await new Promise<void>((resolve) => { release = resolve })
      api.quietly({ ...NONE, hub: GUEST(), joins: (await api.view()).joins!.filter((join) => join.project !== project) })
      return { ok: true, posted: true }
    })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'garden')
    await flush()
    press('connect-join-0-leave')
    await flush()
    expect(confirmText()).toBeNull()
    expect(choices()[0]!.disabled).toBe(true)
    expect(choices()[0]!.value).toBe('garden')
    release()
    await flush()
    expect(api.joinProject).toHaveBeenCalledWith(ID, 'garden', 'garden')
    expect(choices()[0]!.value).toBe('garden')
  })

  // PR 4 re-review, nit: while joined, the plans line speaks of plans made before the join
  it('while a project is joined, the plans line says plans made there before the join stay', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST(), joins: [{ project: 'shed', hubProject: 'garden' }] })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    expect(plansLine()).toBe('Plans made in shed before you joined stay on this Mac, and your agents can’t update them.')
    // asked to switch to garden, not joined yet: the line before joining, for garden
    choose(choices()[0], 'garden')
    await flush()
    expect(plansLine()).toBe(PLANS('garden'))
  })

  it('choosing a project when nothing is joined joins at once, with no question', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST() })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choose(choices()[0], 'shed')
    await flush()
    expect(confirmText()).toBeNull()
    expect(api.joinProject).toHaveBeenCalledWith(ID, 'shed', 'garden')
  })

  it('a choice keeps focus across main\u2019s redraw', async () => {
    const api = connectBridge({ ...NONE, hub: GUEST() })
    draw(api, localDesk(), 'MacIntel', LOCAL)
    await flush()
    choices()[0]!.focus()
    choose(choices()[0], 'shed')
    await flush()
    expect(document.activeElement).toBe(choices()[0])
  })
})
