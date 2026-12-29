// @vitest-environment jsdom
// test/dom/settings-remote.test.ts — #617 PR 2d: Settings → Macs, the hub's sharing half
// (public/remote-settings.js), drawn from a stubbed agentInboxRemoteEntry bridge. Most tests draw
// the section into a bare host; the last ones boot the real app to check where it sits.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem, setOwnerName, upsertPerson } from '../../src/store.js'
import { T0, bootApp, click, freshDb, pollTick, row, settle, type as typeInto, useDomTest } from './harness.js'

useDomTest()

const HOST = 'hub.example.ts.net'
const A = 'aaaaaaaaaaaaaaaa'
const B = 'bbbbbbbbbbbbbbbb'
const D1 = '1'.repeat(64)
const D2 = '2'.repeat(64)
const CODE = '7K3QX-9M2PD'

type View = Record<string, unknown>

const OFF: View = {
  available: true, enabled: false, host: null, port: 4320, devices: [], guests: [], unreadableDevices: 0, problem: null, flag: false, digest: D1,
  wanted: false, stopped: null, resume: null, needsOwner: null, stateSaved: true, serve: null, removalHint: null,
  command: 'tailscale serve --bg 4320', loginItem: { available: true, openAtLogin: false, needsApproval: false }, listening: false,
  listenError: null, changes: null, refusal: null, inboxUnreachable: false,
}
const ON: View = { ...OFF, enabled: true, host: HOST, wanted: true, serve: { ok: true }, listening: true }
const LAPTOP = { id: A, label: 'laptop', pairedAt: '2026-07-19T09:00:00.000Z' }
const NONE_CHANGES = {
  unknown: false, missing: false, unreadable: false, switched: null, address: false, account: false, port: false,
  added: [], removed: [], keyChanged: [], unreadableAdded: 0, unreadableRemoved: 0, guestsAdded: [], guestsRemoved: [], guestsChanged: [],
}

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxRemoteEntry')
  Reflect.deleteProperty(navigator, 'clipboard')
  document.body.replaceChildren()
})

/** A main process as far as the panel can tell: get() answers `view`, and each operation is a spy. */
function bridge(start: View = OFF) {
  let view: View = structuredClone(start)
  let listener: (() => void) | null = null
  const api = {
    get: vi.fn(async () => structuredClone(view)),
    turnOn: vi.fn(async (): Promise<View> => { view = { ...view, ...ON, devices: view.devices }; return { ok: true, voidedCode: false, devicesRemoved: 0, droppedEntries: 0 } }),
    turnOff: vi.fn(async (): Promise<View> => { view = { ...view, enabled: false, wanted: false }; return { ok: true, voidedCode: false } }),
    removeDevice: vi.fn(async (id: string): Promise<View> => {
      view = { ...view, devices: (view.devices as Array<{ id: string }>).filter((d) => d.id !== id), digest: D2 }
      return { ok: true, voidedCode: true }
    }),
    clearUnreadable: vi.fn(async (): Promise<View> => { view = { ...view, unreadableDevices: 0 }; return { ok: true, voidedCode: false, removed: 2 } }),
    repairPermissions: vi.fn(async (): Promise<View> => { view = { ...OFF }; return { ok: true, voidedCode: false, devicesRemoved: 1 } }),
    acknowledge: vi.fn(async (_digest: string): Promise<View> => { view = { ...view, flag: false }; return { ok: true } }),
    test: vi.fn(async (): Promise<View> => ({ ok: true })),
    addDevice: vi.fn(async (): Promise<View> => ({ ok: true, code: CODE, expiresAt: new Date(Date.now() + 600_000).toISOString() })),
    setOpenAtLogin: vi.fn(async (value: boolean): Promise<View> => {
      view = { ...view, loginItem: { available: true, openAtLogin: value, needsApproval: false } }
      return { ok: true, openAtLogin: value }
    }),
    turnOnRemovingDevices: vi.fn(async (): Promise<View> => {
      view = { ...view, ...ON, devices: [], refusal: null }
      return { ok: true, voidedCode: false, devicesRemoved: 2, droppedEntries: 0 }
    }),
    recheck: vi.fn(async (): Promise<View> => ({ ok: true })),
    addGuest: vi.fn(async (_account: string, _projects: string[]): Promise<View> => ({ ok: true, code: CODE, expiresAt: new Date(Date.now() + 600_000).toISOString() })),
    setGuestProjects: vi.fn(async (id: string, projects: string[]): Promise<View> => {
      view = { ...view, guests: (view.guests as Array<{ id: string }>).map((g) => (g.id === id ? { ...g, projects } : g)), digest: D2 }
      return { ok: true, voidedCode: false }
    }),
    // shared project (task 4.2): a guest's name, the owner's own name, and a guest's agents per project
    setGuestName: vi.fn(async (id: string, name: string): Promise<View> => {
      view = { ...view, guests: (view.guests as Array<{ id: string }>).map((g) => (g.id === id ? { ...g, name: name.trim() || null, ...(name.trim() ? {} : { agents: [] }) } : g)) }
      return { ok: true, voidedCode: false }
    }),
    setOwnerName: vi.fn(async (name: string): Promise<View> => {
      view = { ...view, ownerName: name.trim() || null }
      return { ok: true, voidedCode: false }
    }),
    setGuestAgents: vi.fn(async (id: string, project: string, on: boolean): Promise<View> => {
      view = {
        ...view,
        guests: (view.guests as Array<{ id: string; agents?: string[] }>).map((g) => (g.id === id
          ? { ...g, agents: on ? [...new Set([...(g.agents ?? []), project])].sort() : (g.agents ?? []).filter((name) => name !== project) }
          : g)),
      }
      return { ok: true, voidedCode: false }
    }),
    onChange: vi.fn((fn: (() => void) | null) => { listener = fn; return true }),
  }
  Object.defineProperty(window, 'agentInboxRemoteEntry', { configurable: true, value: api })
  return Object.assign(api, {
    set(next: View) { view = structuredClone(next) },
    current: () => view,
    ping() { listener?.() },
  })
}

async function draw(projects: string[] = ['garden', 'kitchen', '@sessions']): Promise<HTMLElement | null> {
  const mod = await import('../../public/remote-settings.js')
  const host = document.createElement('div')
  host.id = 'host'
  document.body.appendChild(host)
  const section = mod.renderRemoteSettings(host, { projects: () => projects })
  await settle()
  return section as HTMLElement | null
}

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(`#remote-settings ${selector}`)
const text = (selector: string) => $(selector)?.textContent ?? null
const sw = () => $<HTMLInputElement>('#remote-switch')
const status = () => text('#remote-status')
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>('#remote-settings button')].find((b) => b.textContent === label) ?? null
const toggle = (el: HTMLInputElement | null) => {
  if (!el) throw new Error('no checkbox')
  el.click()
}
const instruction = () => text('.remote-instruction p')
const refusal = () => text('.remote-refusal p')

/** main refusing the next switch-on, as it does: the refusal comes back in get() (review round 1, item 4) */
function refuse(api: ReturnType<typeof bridge>, reason: string, step: string, devices: number | null = null) {
  api.turnOn.mockImplementationOnce(async () => {
    api.set({ ...api.current(), refusal: { reason, step, devices, at: Date.now() } })
    return devices === null ? { ok: false, reason, step } : { ok: false, reason, step, devices }
  })
}

describe('Settings → Macs, sharing this Inbox: what it shows', () => {
  it('off: the switch with the risk under its label, open at login; no status line, no Paired Macs, nothing else', async () => {
    bridge(OFF)
    const section = await draw()
    expect(section?.id).toBe('remote-settings')
    // the Macs group's own name is the heading
    expect($('h3')).toBeNull()
    expect(sw()?.type).toBe('checkbox')
    expect(sw()?.getAttribute('role')).toBe('switch')
    expect(sw()?.checked).toBe(false)
    const row = sw()!.closest('label')!
    expect(row.querySelector('.settings-row-label')?.textContent).toBe('Let my other Macs use this Inbox')
    expect(row.lastElementChild).toBe(sw())
    // plain off says nothing the switch does not
    expect(status()).toBe('Off')
    expect($<HTMLElement>('#remote-status')?.hidden).toBe(true)
    expect(text('.remote-risk')).toBe('A paired Mac can read everything here and send messages to your sessions, which may act without asking.')
    expect(sw()?.getAttribute('aria-describedby')).toBe($('.remote-risk')?.id)
    expect(button('Add a Mac')).toBeNull()
    expect($('.remote-instruction')).toBeNull()
    expect($('.remote-flag')).toBeNull()
    expect($('.remote-devices')).toBeNull()
    expect($('#remote-test')).toBeNull()
    expect($('.remote-removal')).toBeNull()
    expect($('.remote-not-saved')).toBeNull()
    const login = document.getElementById('remote-login')!.closest('label')!
    expect(login.querySelector('.settings-row-label')?.textContent).toBe('Open at login')
    expect(login.querySelector('.settings-row-hint')?.textContent).toBe('So sharing comes back after this Mac restarts.')
  })

  it('on: Paired Macs with Add a Mac and Test; the address is in the status line, out of sight', async () => {
    bridge({ ...ON, devices: [LAPTOP] })
    await draw()
    expect(sw()?.checked).toBe(true)
    expect(status()).toBe(`On, at https://${HOST}`)
    expect($<HTMLElement>('#remote-status')?.hidden).toBe(true)
    expect(button('Copy address')).toBeNull()
    expect(text('.remote-devices-head h4')).toBe('Paired Macs')
    expect(button('Add a Mac')?.disabled).toBe(false)
    expect(button('Test')).not.toBeNull()
  })

  it('switching on asks main, and switching off too', async () => {
    const api = bridge(OFF)
    await draw()
    toggle(sw())
    await settle()
    expect(api.turnOn).toHaveBeenCalledOnce()
    expect(status()).toBe(`On, at https://${HOST}`)
    toggle(sw())
    await settle()
    expect(api.turnOff).toHaveBeenCalledOnce()
    expect(status()).toBe('Off')
  })

  it.each([
    ['tailscale_not_running', 'Tailscale is not running', 'Open Tailscale on this Mac and connect. Sharing then comes back by itself.'],
    ['tailscale_unreadable', 'Agent Inbox can’t read Tailscale', 'Check that Tailscale is running on this Mac. Sharing then comes back by itself.'],
    // review round 1, item 11: what Tailscale said, when main knows it
    ['self_not_ok:no_login', 'Tailscale is signed out', 'Sign in to Tailscale on this Mac. Sharing then comes back by itself.'],
    ['self_not_ok:no_cli', 'Tailscale is not installed', 'Install Tailscale on this Mac and sign in. Sharing then comes back by itself.'],
    ['serve_not_ok:foreground', 'another tailscale serve is running', 'Another tailscale serve is running on this Mac. Stop it. Sharing then comes back by itself.'],
    ['serve_not_ok:services', 'a Tailscale Service is set up on this Mac', 'A Tailscale Service is set up on this Mac, and Agent Inbox can’t check what it forwards. Remove it. Sharing then comes back by itself.'],
    ['serve_not_ok:no_handler', 'Tailscale Serve is not set up for Agent Inbox', 'Run this once in Terminal on this Mac, and sharing comes back by itself:'],
    ['serve_not_ok:wrong_target', 'Tailscale Serve on this Mac forwards this address to something else', 'Tailscale Serve on this Mac is forwarding this address to something else. This replaces it:'],
    ['serve_not_ok:unknown_shape', 'Tailscale Serve on this Mac is set up in a way Agent Inbox doesn’t recognise', 'Tailscale Serve on this Mac is set up in a way Agent Inbox doesn’t recognise. Run this in Terminal to see it:'],
    ['serve_not_ok:funnel', 'Tailscale Funnel is on for this Mac', 'Tailscale Funnel would put this Inbox on the internet. Turn Funnel off for this Mac. Sharing then comes back by itself.'],
    ['write_failed', 'Agent Inbox couldn’t save the sharing settings', 'Agent Inbox couldn’t save its sharing settings file. It tries again by itself.'],
    ['changed_outside', 'the sharing settings were changed outside Agent Inbox', 'Agent Inbox is checking the changed settings.'],
  ])('paused (%s): why, the next try, and what to do', async (waiting, why, what) => {
    const nextAt = T0 + 5 * 60_000
    bridge({ ...OFF, host: HOST, wanted: true, stopped: { reason: 'not_running', willResume: true }, resume: { waiting, nextAt } })
    await draw()
    const at = new Date(nextAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    expect(status()).toBe(`Paused: ${why}, next try at ${at}`)
    expect(sw()?.checked).toBe(true)
    expect(instruction()).toBe(what)
    const command = { 'serve_not_ok:no_handler': 'tailscale serve --bg 4320', 'serve_not_ok:wrong_target': 'tailscale serve --bg 4320', 'serve_not_ok:unknown_shape': 'tailscale serve status' }
    expect(text('.remote-instruction pre')).toBe(command[waiting as keyof typeof command] ?? null)
  })

  it('paused with no next try says only why', async () => {
    bridge({ ...OFF, wanted: true, resume: { waiting: 'tailscale_not_running', nextAt: null } })
    await draw()
    expect(status()).toBe('Paused: Tailscale is not running')
  })

  it('needs you: a stop that will not come back by itself, with its reason and what to do', async () => {
    bridge({ ...OFF, host: HOST, stopped: { reason: 'funnel', willResume: false } })
    await draw()
    expect(status()).toBe('Needs you: Tailscale Funnel is on for this Mac')
    expect(sw()?.checked).toBe(false)
    expect(instruction()).toBe('Tailscale Funnel would put this Inbox on the internet. Turn Funnel off for this Mac, then switch on again.')
  })

  it('needs you: this Mac\'s name or account changed', async () => {
    bridge({ ...OFF, host: HOST, needsOwner: 'identity_changed', stopped: { reason: 'identity_changed', willResume: false } })
    await draw()
    expect(status()).toBe('Needs you: this Mac’s Tailscale name or account changed')
    expect(instruction()).toBe('This Mac’s Tailscale name or account changed. Switching on again removes the paired Macs.')
    bridge({ ...OFF, host: HOST, needsOwner: 'identity_changed' })
    document.body.replaceChildren()
    await draw()
    expect(status()).toBe('Needs you: this Mac’s Tailscale name or account changed')
  })

  // review round 1, item 11
  it('a stop that will not resume while sharing is still wanted shows its real reason', async () => {
    bridge({ ...OFF, host: HOST, wanted: true, resume: { waiting: 'needs_owner', nextAt: null }, stopped: { reason: 'funnel', willResume: false } })
    await draw()
    expect(status()).toBe('Needs you: Tailscale Funnel is on for this Mac')
    expect(instruction()).toBe('Tailscale Funnel would put this Inbox on the internet. Turn Funnel off for this Mac, then switch on again.')
  })

  it('a stop Agent Inbox made to keep sharing off is only Off: the flag says the rest', async () => {
    bridge({ ...OFF, stopped: { reason: 'not_wanted', willResume: false } })
    await draw()
    expect(status()).toBe('Off')
    expect($('.remote-instruction')).toBeNull()
  })

  // review round 2, item 1: the status line is the present; a refused switch-on is a message under it
  it.each([
    ['serve', 'no_handler', 'Tailscale Serve wasn’t set up for Agent Inbox. Run this once in Terminal on this Mac, then switch on again:', 'tailscale serve --bg 4320'],
    ['serve', 'wrong_target', 'Tailscale Serve on this Mac was forwarding this address to something else. Tailscale Serve on this Mac is forwarding this address to something else. This replaces it:', 'tailscale serve --bg 4320'],
    ['serve', 'handler_fields', 'Tailscale Serve on this Mac was forwarding this address to something else. Tailscale Serve on this Mac is forwarding this address to something else. This replaces it:', 'tailscale serve --bg 4320'],
    ['serve', 'not_https', 'Tailscale Serve on this Mac was set up in a way Agent Inbox doesn’t recognise. Tailscale Serve on this Mac is set up in a way Agent Inbox doesn’t recognise. Run this in Terminal to see it:', 'tailscale serve status'],
    ['serve', 'foreground', 'another tailscale serve was running. Another tailscale serve is running on this Mac. Stop it, then switch on again.', null],
    ['serve', 'services', 'a Tailscale Service was set up on this Mac. A Tailscale Service is set up on this Mac, and Agent Inbox can’t check what it forwards. Remove it, then switch on again.', null],
    ['serve', 'other_path', 'Tailscale Serve on this Mac was forwarding other things too. Tailscale Serve on this Mac has other settings that could reach this Inbox. Remove them, then switch on again.', null],
    ['self', 'no_cli', 'Tailscale wasn’t installed. Install Tailscale on this Mac and sign in, then switch on again.', null],
    ['self', 'not_running', 'Tailscale wasn’t running. Open Tailscale on this Mac and connect, then switch on again.', null],
    ['self', 'no_login', 'Tailscale was signed out. Sign in to Tailscale on this Mac, then switch on again.', null],
    ['self', 'tagged', 'this Mac used a tagged Tailscale login. Sharing needs a personal Tailscale login on this Mac. Sign in to Tailscale with your own account, then switch on again.', null],
    ['file', 'other_viewer', 'the other copy of Agent Inbox on this Mac was sharing. The other copy of Agent Inbox on this Mac (the installed app or a build from source) is sharing. Switch it off there first.', null],
    ['file', 'newer_schema', 'a newer Agent Inbox had saved these settings. A newer version of Agent Inbox saved these settings. Update Agent Inbox to change them.', null],
  ])('switching on refused at %s (%s): the status stays the present, and a message says what happened', async (step, reason, what, command) => {
    const api = bridge(OFF)
    refuse(api, reason, step)
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await draw()
    toggle(sw())
    await settle()
    expect(sw()?.checked).toBe(false)
    expect(status()).toBe('Off')
    expect($('.remote-instruction')).toBeNull()
    expect(document.querySelectorAll('#remote-settings .remote-refusal')).toHaveLength(1)
    expect(refusal()).toBe(`Switching on didn’t work: ${what}`)
    if (command) {
      expect(text('.remote-refusal pre')).toBe(command)
      click(button('Copy', $('.remote-refusal')!))
      await settle()
      expect(writeText).toHaveBeenCalledWith(command)
    } else {
      expect($('.remote-refusal pre')).toBeNull()
    }
    // switching on again that works clears it
    toggle(sw())
    await settle()
    expect($('.remote-refusal')).toBeNull()
  })

  // the reviewer's D5: a refusal never outranks a pause
  it('a refused switch-on beside a live pause: the status says paused, the switch is on, and the refusal is a message', async () => {
    bridge({ ...OFF, host: HOST, wanted: true, resume: { waiting: 'serve_not_ok:funnel', nextAt: null }, refusal: { reason: 'not_running', step: 'self', devices: null, at: T0 } })
    await draw()
    expect(status()).toBe('Paused: Tailscale Funnel is on for this Mac')
    expect(sw()?.checked).toBe(true)
    expect(instruction()).toBe('Tailscale Funnel would put this Inbox on the internet. Turn Funnel off for this Mac. Sharing then comes back by itself.')
    expect(refusal()).toBe('Switching on didn’t work: Tailscale wasn’t running. Open Tailscale on this Mac and connect, then switch on again.')
  })

  it('a refused switch-on lasts 2 minutes at most on the page too', async () => {
    const api = bridge(OFF)
    refuse(api, 'not_running', 'self')
    await draw()
    toggle(sw())
    await settle()
    expect($('.remote-refusal')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(121_000)
    expect($('.remote-refusal')).toBeNull()
    expect(status()).toBe('Off')
  })

  it('a refusal that says what the status line already says is not said twice', async () => {
    const api = bridge({ ...OFF, problem: 'open_to_others' })
    refuse(api, 'open_to_others', 'file')
    await draw()
    toggle(sw())
    await settle()
    expect(status()).toBe('Needs you: other accounts on this Mac can read the sharing settings')
    expect($('.remote-refusal')).toBeNull()
    expect(document.querySelectorAll('#remote-settings button')).toSatisfy((buttons: NodeListOf<HTMLButtonElement>) => [...buttons].filter((b) => b.textContent === 'Make it private').length === 1)
  })

  it('a file other accounts can read: says so and offers to make it private', async () => {
    const api = bridge({ ...OFF, problem: 'open_to_others' })
    await draw()
    expect(status()).toBe('Needs you: other accounts on this Mac can read the sharing settings')
    expect(instruction()).toBe('Other accounts on this Mac can read the sharing settings file. Making it private switches sharing off and removes the paired Macs.')
    click(button('Make it private'))
    await settle()
    expect(api.repairPermissions).toHaveBeenCalledOnce()
    expect(status()).toBe('Off')
    expect(text('.remote-message')).toBe('The sharing settings file is private again. Sharing is off, and 1 paired Mac was removed.')
  })

  // review round 1, item 8; round 2, item 4: the paired Macs are named
  it('asks before switching on removes the paired Macs, and removes them only when told to', async () => {
    const api = bridge({ ...OFF, devices: [LAPTOP, { id: B, label: 'desk', pairedAt: null }] })
    refuse(api, 'would_remove_devices', 'file', 2)
    await draw()
    toggle(sw())
    await settle()
    expect(sw()?.checked).toBe(false)
    expect(status()).toBe('Off')
    expect(refusal()).toBe('This Mac’s Tailscale name or account has changed since these Macs were paired. Switching on removes the 2 paired Macs; pair them again afterwards.')
    click(button('Switch on and remove them'))
    await settle()
    expect(api.turnOnRemovingDevices).toHaveBeenCalledOnce()
    expect(status()).toBe(`On, at https://${HOST}`)
    expect(text('.remote-message')).toBe('Switching on removed 2 paired Macs. Pair them again with Add a Mac.')
  })

  it('names the one paired Mac it would remove, as text', async () => {
    const label = '<b>laptop</b>'
    const api = bridge({ ...OFF, devices: [{ ...LAPTOP, label }] })
    refuse(api, 'would_remove_devices', 'file', 1)
    await draw()
    toggle(sw())
    await settle()
    expect(refusal()).toBe(`This Mac’s Tailscale name or account has changed since ${label} was paired. Switching on removes ${label}; pair it again afterwards.`)
    expect(document.querySelector('#remote-settings .remote-refusal b')).toBeNull()
    expect(button('Switch on and remove it')).not.toBeNull()
    expect(button('Switch on and remove them')).toBeNull()
  })

  it('Cancel leaves sharing off and the paired Macs as they are', async () => {
    const api = bridge({ ...OFF, devices: [LAPTOP] })
    refuse(api, 'would_remove_devices', 'file', 1)
    await draw()
    toggle(sw())
    await settle()
    expect(refusal()).toBe('This Mac’s Tailscale name or account has changed since laptop was paired. Switching on removes laptop; pair it again afterwards.')
    click(button('Cancel'))
    await settle()
    expect(api.turnOnRemovingDevices).not.toHaveBeenCalled()
    expect($('.remote-refusal')).toBeNull()
    expect(status()).toBe('Off')
    expect(text('.remote-device-label')).toBe('laptop')
  })

  it('the question to remove paired Macs lasts 2 minutes at most, like any message', async () => {
    const api = bridge({ ...OFF, devices: [LAPTOP] })
    refuse(api, 'would_remove_devices', 'file', 1)
    await draw()
    toggle(sw())
    await settle()
    await vi.advanceTimersByTimeAsync(121_000)
    expect(button('Switch on and remove it')).toBeNull()
  })

  // review round 1, item 4: what is drawn comes from get() alone
  it('a refusal main dropped because the file changed is not drawn: the newer problem is', async () => {
    const api = bridge(OFF)
    refuse(api, 'no_handler', 'serve')
    await draw()
    toggle(sw())
    await settle()
    expect(refusal()).toMatch(/^Switching on didn’t work: Tailscale Serve wasn’t set up/)
    api.set({ ...OFF, problem: 'open_to_others' })
    api.ping()
    await settle()
    expect(status()).toBe('Needs you: other accounts on this Mac can read the sharing settings')
    expect(instruction()).toMatch(/^Other accounts on this Mac can read/)
    expect($('.remote-refusal')).toBeNull()
  })

  // review round 2, item 5
  it('on, but the app can\'t reach its own Inbox: needs you, and what to do', async () => {
    bridge({ ...ON, listening: false, inboxUnreachable: true })
    await draw()
    expect(status()).toBe('Needs you: Agent Inbox can’t reach its own Inbox')
    expect(instruction()).toBe('Quit and reopen Agent Inbox.')
  })

  // review round 1, item 3
  it('a port another program holds: needs you, what to do, and Test says the same', async () => {
    const api = bridge({ ...ON, listening: false, listenError: 'port_in_use' })
    api.test.mockResolvedValueOnce({ ok: false, reason: 'port_in_use', rose: null })
    await draw()
    expect(status()).toBe('Needs you: another program on this Mac is using port 4320')
    expect(sw()?.checked).toBe(true)
    expect(instruction()).toBe('Quit that program, or switch sharing off. Until then Tailscale forwards your other Macs to it.')
    expect(button('Add a Mac')?.disabled).toBe(true)
    click(button('Test'))
    await settle()
    expect(text('.remote-test-result')).toBe('Another program on this Mac is using port 4320. Quit that program, or switch sharing off. Until then Tailscale forwards your other Macs to it.')
  })
})

// #617 PR 2d, from the real-app run: the viewer opens the listener a moment after the file says on
describe('while the Inbox is starting to answer', () => {
  it('on but not listening yet: "On, starting…", with Test and Add a Mac disabled until it listens', async () => {
    const api = bridge({ ...ON, listening: false })
    await draw()
    expect(status()).toBe('On, starting…')
    expect(sw()?.checked).toBe(true)
    expect(button('Test')?.disabled).toBe(true)
    expect(button('Add a Mac')?.disabled).toBe(true)
    expect(button('Copy address')).toBeNull()
    api.set({ ...ON, listening: true })
    api.ping()
    await settle()
    expect(status()).toBe(`On, at https://${HOST}`)
    expect(button('Test')?.disabled).toBe(false)
    expect(button('Add a Mac')?.disabled).toBe(false)
  })

  it('a Test result goes when a new test starts', async () => {
    const api = bridge(ON)
    await draw()
    api.test.mockResolvedValueOnce({ ok: false, reason: 'no_backend', rose: null })
    click(button('Test'))
    await settle()
    expect(text('.remote-test-result')).toBe('Tailscale is forwarding, but this Inbox isn’t answering.')
    let finish!: (value: View) => void
    api.test.mockImplementationOnce(() => new Promise<View>((resolve) => { finish = resolve }))
    click(button('Test'))
    await settle()
    expect($('.remote-test-result')).toBeNull()
    finish({ ok: true })
    await settle()
    expect(text('.remote-test-result')).toBe('Working: Tailscale reaches this Inbox, and it asks for a paired Mac.')
  })

  it('a Test result goes when the switch changes, even if the change is refused', async () => {
    const api = bridge(ON)
    api.turnOff.mockResolvedValueOnce({ ok: false, reason: 'write_failed' })
    await draw()
    click(button('Test'))
    await settle()
    expect($('.remote-test-result')).not.toBeNull()
    toggle(sw())
    await settle()
    expect(status()).toBe(`On, at https://${HOST}`)
    expect($('.remote-test-result')).toBeNull()
  })

  it.each([
    ['paused', { ...ON, enabled: false, resume: { waiting: 'tailscale_not_running', nextAt: null } }],
    ['off', { ...OFF }],
    ['on, starting again', { ...ON, listening: false }],
    ['on at another address', { ...ON, host: 'other.example.ts.net' }],
  ])('a Test result goes when the state it described changes (%s)', async (_name, next) => {
    const api = bridge(ON)
    await draw()
    click(button('Test'))
    await settle()
    expect($('.remote-test-result')).not.toBeNull()
    api.set(next)
    api.ping()
    await settle()
    expect($('.remote-test-result')).toBeNull()
  })

  it('a Test result stays while nothing it described changed', async () => {
    const api = bridge(ON)
    await draw()
    click(button('Test'))
    await settle()
    api.set({ ...ON, devices: [LAPTOP], digest: D2 })
    api.ping()
    await settle()
    expect(text('.remote-test-result')).toBe('Working: Tailscale reaches this Inbox, and it asks for a paired Mac.')
  })
})

describe('paired Macs', () => {
  it('lists each with its label and when it was paired, and removes one after an inline confirm', async () => {
    const api = bridge({ ...ON, devices: [LAPTOP, { id: B, label: 'desk', pairedAt: null }] })
    await draw()
    expect(text('.remote-devices h4')).toBe('Paired Macs')
    const items = [...document.querySelectorAll('#remote-settings .remote-device')]
    expect(items.map((li) => li.querySelector('.remote-device-label')?.textContent)).toEqual(['laptop', 'desk'])
    const day = new Date(LAPTOP.pairedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })
    expect(items[0]?.querySelector('.remote-device-when')?.textContent).toBe(`paired ${day}`)
    expect(items[1]?.querySelector('.remote-device-when')).toBeNull()

    click($('button[aria-label="Remove laptop"]'))
    await settle()
    expect(api.removeDevice).not.toHaveBeenCalled()
    expect(text('.remote-confirm p')).toBe('Remove laptop?')
    expect(document.activeElement?.textContent).toBe('Keep')
    click(button('Keep'))
    await settle()
    expect($('.remote-confirm')).toBeNull()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove laptop')

    click($('button[aria-label="Remove laptop"]'))
    await settle()
    click(button('Remove', $('.remote-confirm')!))
    await settle()
    expect(api.removeDevice).toHaveBeenCalledWith(A)
    expect([...document.querySelectorAll('#remote-settings .remote-device-label')].map((el) => el.textContent)).toEqual(['desk'])
  })

  it('counts the entries that can\'t be read, and Clear drops them', async () => {
    const api = bridge({ ...ON, devices: [LAPTOP], unreadableDevices: 2 })
    await draw()
    expect(text('.remote-unreadable span')).toBe('2 paired Macs that can’t be read (they can no longer connect)')
    click(button('Clear'))
    await settle()
    expect(api.clearUnreadable).toHaveBeenCalledOnce()
    expect($('.remote-unreadable')).toBeNull()
    api.set({ ...ON, unreadableDevices: 1 })
    api.ping()
    await settle()
    expect(text('.remote-unreadable span')).toBe('1 paired Mac that can’t be read (it can no longer connect)')
  })
})

describe('Add a Mac', () => {
  const codeShown = () => text('.remote-code')

  it('shows the code large, what to do on the other Mac, the address and a countdown', async () => {
    bridge({ ...ON, devices: [LAPTOP] })
    await draw()
    click(button('Add a Mac'))
    await settle()
    expect(codeShown()).toBe(CODE)
    expect(text('.remote-code-help')).toBe('On the other Mac: Settings → Macs → Connect to another Mac, then enter this address and code. It works once, for 10 minutes.')
    expect(text('.remote-code-address')).toBe(`Address: https://${HOST}`)
    expect(text('.remote-code-time')).toBe('Time left: 10:00')
    await vi.advanceTimersByTimeAsync(61_000)
    expect(text('.remote-code-time')).toBe('Time left: 8:59')
  })

  it('goes away when it expires', async () => {
    bridge({ ...ON })
    await draw()
    click(button('Add a Mac'))
    await settle()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(codeShown()).toBeNull()
    expect(text('.remote-add-message')).toBe('That code ran out. Make a new one.')
  })

  it('goes away when it is used, and says which Mac it paired', async () => {
    const api = bridge({ ...ON, devices: [LAPTOP] })
    await draw()
    click(button('Add a Mac'))
    await settle()
    api.set({ ...ON, devices: [LAPTOP, { id: B, label: 'desk', pairedAt: null }], digest: D2 })
    api.ping()
    await settle()
    expect(codeShown()).toBeNull()
    expect(text('.remote-add-message')).toBe('desk can now use this Inbox.')
  })

  it('says it was cancelled when a later change voided it', async () => {
    const api = bridge({ ...ON, devices: [LAPTOP] })
    await draw()
    click(button('Add a Mac'))
    await settle()
    api.set({ ...ON, devices: [LAPTOP], digest: D2 })
    api.ping()
    await settle()
    expect(codeShown()).toBeNull()
    expect(text('.remote-add-message')).toBe('That code was cancelled. Make a new one.')
  })

  it('says it was cancelled when one of its own changes voided it', async () => {
    const api = bridge({ ...ON, devices: [LAPTOP, { id: B, label: 'desk', pairedAt: null }] })
    api.removeDevice.mockImplementationOnce(async () => ({ ok: true, voidedCode: true }))
    await draw()
    click(button('Add a Mac'))
    await settle()
    click($('button[aria-label="Remove desk"]'))
    await settle()
    click(button('Remove', $('.remote-confirm')!))
    await settle()
    expect(codeShown()).toBeNull()
    expect(text('.remote-add-message')).toBe('That code was cancelled. Make a new one.')
  })

  it('says why no code was made', async () => {
    const api = bridge(ON)
    api.addDevice.mockResolvedValueOnce({ ok: false, reason: 'not_listening' })
    await draw()
    click(button('Add a Mac'))
    await settle()
    expect(codeShown()).toBeNull()
    expect(text('.remote-add-message')).toBe('Sharing isn’t ready yet. Try again in a moment.')
  })
})

describe('changed outside Agent Inbox', () => {
  const NONE = {
    unknown: false, missing: false, unreadable: false, switched: null, address: false, account: false, port: false,
    added: [], removed: [], keyChanged: [], unreadableAdded: 0, unreadableRemoved: 0, guestsAdded: [], guestsRemoved: [], guestsChanged: [],
  }
  const FLAGGED: View = {
    ...ON, flag: true, digest: D1, devices: [LAPTOP, { id: B, label: 'stranger', pairedAt: null }], changes: { ...NONE, added: ['stranger'] },
  }
  const lines = () => [...$('.remote-flag')!.querySelectorAll('p, li')].map((el) => el.textContent)
  const END = 'If you didn’t make this change, switch sharing off and remove the paired Macs.'

  it('is at the very top, says what changed and how it is now, and Looks right accepts exactly what is shown', async () => {
    const api = bridge(FLAGGED)
    await draw()
    const section = document.getElementById('remote-settings')!
    expect(section.children[0]?.classList.contains('remote-flag')).toBe(true)
    expect($('.remote-flag')?.getAttribute('role')).toBe('alert')
    expect(lines()).toEqual([
      'The sharing settings were changed outside Agent Inbox.',
      'Mac added: stranger.',
      'This is how the settings are now:',
      `Sharing is on, at https://${HOST}.`,
      'Paired Macs: laptop, stranger.',
      END,
    ])
    click(button('Looks right'))
    await settle()
    expect(api.acknowledge).toHaveBeenCalledWith(D1)
    expect($('.remote-flag')).toBeNull()
  })

  // review round 1, item 7: a change the old box could not show
  it('names every kind of change, with labels only', async () => {
    bridge({
      ...FLAGGED,
      changes: {
        ...NONE, switched: 'on', address: true, account: true, port: true, added: ['desk'], removed: ['old'], keyChanged: ['laptop'], unreadableAdded: 2, unreadableRemoved: 1,
      },
    })
    await draw()
    expect([...$('.remote-flag ul')!.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Sharing was switched on.', 'The address changed.', 'The allowed Tailscale account changed.', 'The port changed.',
      'Mac added: desk.', 'Mac removed: old.', 'The key of laptop changed.',
      '2 paired Macs that can’t be read were added.', '1 paired Mac that can’t be read was removed.',
    ])
  })

  // #701: a guest added or widened by hand is named with what it can now see
  it('names a guest added, changed or removed, with its account and projects, and lists the guests now', async () => {
    const lab = { id: B, label: 'lab', pairedAt: null, account: 'friend@example.com', projects: ['garden', 'kitchen'] }
    bridge({
      ...FLAGGED, devices: [LAPTOP], guests: [lab],
      changes: {
        ...NONE,
        guestsAdded: [{ label: 'lab', account: 'friend@example.com', projects: ['garden', 'kitchen'] }],
        guestsChanged: [{ label: 'shed', account: 'friend@example.com', projects: [] }],
        guestsRemoved: [{ label: 'studio', account: 'owner@example.com', projects: ['garden'] }],
      },
    })
    await draw()
    expect(lines()).toEqual([
      'The sharing settings were changed outside Agent Inbox.',
      'Someone else’s Mac added: lab, for friend@example.com. It sees garden, kitchen.',
      'Someone else’s Mac removed: studio, for owner@example.com.',
      'Someone else’s Mac changed: shed, for friend@example.com. It sees nothing right now.',
      'This is how the settings are now:',
      `Sharing is on, at https://${HOST}.`,
      'Paired Macs: laptop.',
      'Someone else’s Mac: lab, for friend@example.com. It sees garden, kitchen.',
      END,
    ])
  })

  it('when it can\'t tell what changed (the app was closed), says so and shows how it is now', async () => {
    bridge({ ...OFF, flag: true, unreadableDevices: 3, changes: { ...NONE, unknown: true } })
    await draw()
    expect(lines()).toEqual([
      'The sharing settings were changed outside Agent Inbox.',
      'Agent Inbox can’t tell what changed, because it happened while the app was closed. This is how the settings are now:',
      'Sharing is off.', 'No paired Macs.', '3 paired Macs that can’t be read (they can no longer connect).', END,
    ])
    expect(button('Looks right')).not.toBeNull()
  })

  it('a file it can\'t read: says so, offers no Looks right, and never says "No paired Macs."', async () => {
    for (const view of [{ ...OFF, flag: true, problem: 'not_json', changes: { ...NONE, unreadable: true } }, { ...OFF, flag: true, problem: 'bad_devices', changes: { ...NONE } }]) {
      document.body.replaceChildren()
      bridge(view)
      await draw()
      expect(lines()).toEqual([
        'The sharing settings were changed outside Agent Inbox.',
        'Agent Inbox can’t read the sharing settings file, so it can’t show what is in it.', END,
      ])
      expect(button('Looks right')).toBeNull()
    }
  })

  it('a file that was removed', async () => {
    bridge({ ...OFF, flag: true, changes: { ...NONE, missing: true } })
    await draw()
    expect(lines()).toEqual([
      'The sharing settings were changed outside Agent Inbox.', 'The sharing settings file was removed.',
      'This is how the settings are now:', 'Sharing is off.', 'No paired Macs.', END,
    ])
  })

  it('when it changed again, redraws and says so, and the next Looks right sends the new digest', async () => {
    const api = bridge(FLAGGED)
    api.acknowledge.mockImplementationOnce(async () => {
      api.set({
        ...FLAGGED, digest: D2, devices: [LAPTOP, { id: B, label: 'stranger', pairedAt: null }, { id: 'cccccccccccccccc', label: 'third', pairedAt: null }],
        changes: { ...NONE, added: ['stranger', 'third'] },
      })
      return { ok: false, reason: 'changed' }
    })
    await draw()
    click(button('Looks right'))
    await settle()
    expect(api.acknowledge).toHaveBeenLastCalledWith(D1)
    expect(text('.remote-flag-message')).toBe('It changed again; check the list.')
    expect(lines()).toContain('Paired Macs: laptop, stranger, third.')
    click(button('Looks right'))
    await settle()
    expect(api.acknowledge).toHaveBeenLastCalledWith(D2)
  })

  it('"It changed again" goes once the flag goes', async () => {
    const api = bridge(FLAGGED)
    api.acknowledge.mockImplementationOnce(async () => { api.set({ ...FLAGGED, digest: D2 }); return { ok: false, reason: 'changed' } })
    await draw()
    click(button('Looks right'))
    await settle()
    expect(text('.remote-flag-message')).toBe('It changed again; check the list.')
    api.set({ ...FLAGGED, digest: D2, flag: false, changes: null })
    api.ping()
    await settle()
    api.set({ ...FLAGGED, digest: D2 })
    api.ping()
    await settle()
    expect($('.remote-flag-message')).toBeNull()
  })

  it('a ping between drawing and pressing redraws first: what is acknowledged is what is on screen', async () => {
    const api = bridge(FLAGGED)
    await draw()
    api.set({ ...FLAGGED, digest: D2, devices: [LAPTOP], changes: { ...NONE, keyChanged: ['laptop'] } })
    api.ping()
    await settle()
    expect(lines()).toContain('Paired Macs: laptop.')
    click(button('Looks right'))
    await settle()
    expect(api.acknowledge).toHaveBeenCalledWith(D2)
  })
})

// review round 1, item 5
describe('while an operation runs', () => {
  const controls = () => [...document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('#remote-settings button, #remote-settings input')]

  it.each([
    ['turnOn', OFF, () => toggle(sw()), 'Switching on…'],
    ['turnOff', ON, () => toggle(sw()), 'Switching off…'],
    ['test', ON, () => click(button('Test')), 'Testing…'],
    ['addDevice', ON, () => click(button('Add a Mac')), 'Making a code…'],
  ] as const)('%s: every control is disabled and the status says so; the switch shows what the file says', async (op, start, act, words) => {
    const api = bridge(start)
    let finish!: (value: View) => void
    ;(api[op] as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<View>((resolve) => { finish = resolve }))
    await draw()
    act()
    await settle()
    expect(status()).toBe(words)
    expect(sw()?.checked).toBe(start.enabled)
    // off has the switch and open at login; on adds Add a Mac and Test
    expect(controls().length).toBeGreaterThanOrEqual(2)
    for (const el of controls()) expect(el.disabled, el.textContent || el.id).toBe(true)
    // a click on the switch now changes nothing
    toggle(sw())
    await settle()
    expect(api.turnOn.mock.calls.length + api.turnOff.mock.calls.length).toBe(op === 'turnOn' || op === 'turnOff' ? 1 : 0)
    finish(op === 'addDevice' ? { ok: false, reason: 'failed' } : { ok: true })
    await settle()
    expect(controls().some((el) => !el.disabled)).toBe(true)
  })

  it('Removing… while a paired Mac is removed', async () => {
    const api = bridge({ ...ON, devices: [LAPTOP] })
    let finish!: (value: View) => void
    api.removeDevice.mockImplementationOnce(() => new Promise<View>((resolve) => { finish = resolve }))
    await draw()
    click($('button[aria-label="Remove laptop"]'))
    await settle()
    click(button('Remove', $('.remote-confirm')!))
    await settle()
    expect(status()).toBe('Removing…')
    finish({ ok: true })
    await settle()
  })

  it('switching off while switching on is still running: the click is not taken, and the switch shows the file', async () => {
    const api = bridge(OFF)
    let finish!: () => void
    api.turnOn.mockImplementationOnce(() => new Promise<View>((resolve) => { finish = () => { api.set(ON); resolve({ ok: true }) } }))
    await draw()
    toggle(sw())
    await settle()
    expect(sw()?.checked).toBe(false)
    toggle(sw())
    await settle()
    expect(api.turnOff).not.toHaveBeenCalled()
    finish()
    await settle()
    expect(status()).toBe(`On, at https://${HOST}`)
    expect(sw()?.checked).toBe(true)
    expect(sw()?.disabled).toBe(false)
  })
})

// review round 1, item 10
describe('messages last only as long as what they speak of', () => {
  it('"<label> can now use this Inbox." goes when that Mac is removed', async () => {
    const api = bridge(ON)
    await draw()
    click(button('Add a Mac'))
    await settle()
    api.set({ ...ON, devices: [LAPTOP], digest: D2 })
    api.ping()
    await settle()
    expect(text('.remote-add-message')).toBe('laptop can now use this Inbox.')
    click($('button[aria-label="Remove laptop"]'))
    await settle()
    click(button('Remove', $('.remote-confirm')!))
    await settle()
    expect($('.remote-add-message')).toBeNull()
  })

  it('and when sharing goes off', async () => {
    const api = bridge(ON)
    await draw()
    click(button('Add a Mac'))
    await settle()
    api.set({ ...ON, devices: [LAPTOP], digest: D2 })
    api.ping()
    await settle()
    toggle(sw())
    await settle()
    expect(status()).toBe('Off')
    expect($('.remote-add-message')).toBeNull()
  })

  it('and after 2 minutes at the latest, as any other message', async () => {
    const api = bridge({ ...OFF, problem: 'open_to_others' })
    await draw()
    click(button('Make it private'))
    await settle()
    expect($('.remote-message')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(119_000)
    expect($('.remote-message')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(2_000)
    expect($('.remote-message')).toBeNull()
    void api
  })

  it('a failure line goes at the next change', async () => {
    const api = bridge(ON)
    api.turnOff.mockResolvedValueOnce({ ok: false, reason: 'write_failed' })
    await draw()
    toggle(sw())
    await settle()
    expect(text('.remote-message')).toBe('Agent Inbox couldn’t save its sharing settings file. Try again.')
    api.set({ ...ON, digest: D2 })
    api.ping()
    await settle()
    expect($('.remote-message')).toBeNull()
  })
})

describe('Test, the removal command, open at login and the saved record', () => {
  it.each([
    [{ ok: true }, 'Working: Tailscale reaches this Inbox, and it asks for a paired Mac.'],
    [{ ok: false, reason: 'unreachable', rose: null }, `This Mac couldn’t reach https://${HOST} through Tailscale. Check Tailscale Serve.`],
    [{ ok: false, reason: 'not_refused', rose: null }, `https://${HOST} answered without asking for a paired Mac. Check Tailscale Serve.`],
    [{ ok: false, reason: 'no_device_count', rose: 'login' }, 'Tailscale reached this Inbox without your login. Check that this Mac is signed in to Tailscale as you.'],
  ])('Test says %j in words', async (result, words) => {
    const api = bridge(ON)
    api.test.mockResolvedValueOnce(result)
    await draw()
    click(button('Test'))
    await settle()
    expect(text('.remote-test-result')).toBe(words)
  })

  it('off, with a Tailscale configuration still there: the command that removes it, with Copy', async () => {
    bridge({ ...OFF, host: HOST, removalHint: 'tailscale serve --https=443 off' })
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await draw()
    expect(text('.remote-removal p')).toBe('Tailscale is still forwarding to this Mac. To stop it:')
    expect(text('.remote-removal pre')).toBe('tailscale serve --https=443 off')
    click(button('Copy', $('.remote-removal')!))
    await settle()
    expect(writeText).toHaveBeenCalledWith('tailscale serve --https=443 off')
  })

  it('open at login: set through main; absent in a checkout build', async () => {
    const api = bridge(OFF)
    await draw()
    const box = $<HTMLInputElement>('#remote-login')
    expect(box?.type).toBe('checkbox')
    toggle(box)
    await settle()
    expect(api.setOpenAtLogin).toHaveBeenCalledWith(true)
    expect($<HTMLInputElement>('#remote-login')?.checked).toBe(true)
    document.body.replaceChildren()
    bridge({ ...OFF, loginItem: { available: false, openAtLogin: false, needsApproval: false } })
    await draw()
    expect($('#remote-login')).toBeNull()
    expect($('.remote-login')).toBeNull()
  })

  it('says when its record of these settings could not be saved', async () => {
    bridge({ ...ON, stateSaved: false })
    await draw()
    expect(text('.remote-not-saved')).toBe('Agent Inbox couldn’t save its record of these settings; the next start will ask you to review them.')
  })

  // review round 1, item 12
  it('says when macOS wants the login item allowed', async () => {
    bridge({ ...OFF, loginItem: { available: true, openAtLogin: true, needsApproval: true } })
    await draw()
    expect(text('.remote-login-approval')).toBe('Allow Agent Inbox in System Settings → General → Login Items.')
    document.body.replaceChildren()
    bridge({ ...OFF, loginItem: { available: true, openAtLogin: true, needsApproval: false } })
    await draw()
    expect($('.remote-login-approval')).toBeNull()
  })
})

describe('when it is not available', () => {
  it('a viewer this app did not start: quit and reopen', async () => {
    const api = bridge(OFF)
    api.get.mockResolvedValue({ available: false, reason: 'unowned' })
    await draw()
    expect(text('.remote-unavailable')).toBe('Another Agent Inbox viewer is running on this Mac, so this window can’t change sharing. Quit it, then reopen Agent Inbox.')
    expect(sw()).toBeNull()
    expect($('.remote-risk')).toBeNull()
  })

  it('another platform: says where it works', async () => {
    const api = bridge(OFF)
    api.get.mockResolvedValue({ available: false, reason: 'unsupported' })
    await draw()
    expect(text('.remote-unavailable')).toBe('Sharing this Inbox with your other Macs works on macOS.')
    expect(sw()).toBeNull()
  })

  it('no bridge at all (a browser, or this page on another Mac): nothing is drawn', async () => {
    expect(await draw()).toBeNull()
    expect(document.getElementById('remote-settings')).toBeNull()
    expect(document.getElementById('host')?.children).toHaveLength(0)
  })
})

describe('safety and keyboard', () => {
  it('every string is text: a label holding markup stays text', async () => {
    const label = '<img src=x onerror=alert(1)>'
    bridge({ ...ON, flag: true, devices: [{ id: A, label, pairedAt: null }], changes: { ...NONE_CHANGES, added: [label], keyChanged: [label] } })
    await draw()
    expect(document.querySelector('#remote-settings img')).toBeNull()
    expect(text('.remote-device-label')).toBe(label)
    const flagText = [...$('.remote-flag')!.querySelectorAll('p, li')].map((el) => el.textContent)
    expect(flagText).toContain(`Paired Macs: ${label}.`)
    expect(flagText).toContain(`Mac added: ${label}.`)
    expect(flagText).toContain(`The key of ${label} changed.`)
    expect($('button[aria-label="Remove <img src=x onerror=alert(1)>"]')).not.toBeNull()
  })

  it('every control is a real button or checkbox with a name, in reading order', async () => {
    bridge({ ...ON, flag: true, devices: [LAPTOP], unreadableDevices: 1, removalHint: null, problem: null, changes: { ...NONE_CHANGES, unknown: true } })
    await draw()
    const controls = [...document.querySelectorAll<HTMLElement>('#remote-settings button, #remote-settings input, #remote-settings [tabindex]')]
    // a switch is named by the row that holds it
    const name = (el: HTMLElement) => el.getAttribute('aria-label') ?? (el instanceof HTMLInputElement ? el.closest('label')?.querySelector('.settings-row-label')?.textContent : el.textContent)
    expect(controls.map((el) => [el.tagName, (el as HTMLInputElement).type, name(el)])).toEqual([
      ['BUTTON', 'button', 'Looks right'],
      ['INPUT', 'checkbox', 'Let my other Macs use this Inbox'],
      ['BUTTON', 'button', 'Add a Mac'],
      ['BUTTON', 'button', 'Add someone else’s Mac'],
      ['BUTTON', 'button', 'Test'],
      ['BUTTON', 'button', 'Remove laptop'],
      ['BUTTON', 'button', 'Clear'],
      ['INPUT', 'checkbox', 'Open at login'],
    ])
    for (const el of controls) expect(el.tabIndex, name(el) ?? '').toBe(0)
  })

  it('nothing is drawn twice on repeated changes, and focus stays where it was', async () => {
    const api = bridge({ ...ON, devices: [LAPTOP], removalHint: null })
    await draw()
    button('Test')!.focus()
    for (let i = 0; i < 5; i += 1) api.ping()
    await settle()
    expect(document.querySelectorAll('#remote-settings')).toHaveLength(1)
    expect(document.querySelectorAll('#remote-settings #remote-switch')).toHaveLength(1)
    expect(document.querySelectorAll('#remote-settings .remote-device')).toHaveLength(1)
    expect(document.querySelectorAll('#remote-settings .remote-risk')).toHaveLength(1)
    expect(document.activeElement?.textContent).toBe('Test')
    expect(api.onChange).toHaveBeenCalledOnce()
  })
})

describe('in the app', () => {
  it('sits after the other Settings sections, and asks main again when Settings opens', async () => {
    const api = bridge(OFF)
    db = freshDb()
    await bootApp(db)
    const section = document.getElementById('remote-settings')
    expect(section).not.toBeNull()
    for (const id of ['link-settings', 'terminal-settings']) {
      const other = document.getElementById(id)
      if (other) expect(other.compareDocumentPosition(section!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
    const calls = api.get.mock.calls.length
    click(document.getElementById('gear'))
    await settle()
    expect(api.get.mock.calls.length).toBeGreaterThan(calls)
    // review round 1, item 6: and main reads Serve again for the removal hint
    expect(api.recheck).toHaveBeenCalled()
  })

  it('is not drawn in a browser', async () => {
    db = freshDb()
    await bootApp(db)
    expect(document.getElementById('remote-settings')).toBeNull()
  })
})


// #701 slice 4: what each paired Mac sees, Add someone else's Mac, and Change projects
describe('guests: Settings → Macs on the hub', () => {
  const STUDIO = 'studio.tail1234.ts.net'
  const C = 'cccccccccccccccc'
  const LAB = { id: B, label: 'lab', pairedAt: '2026-12-05T09:00:00.000Z', account: 'friend@example.com', projects: ['garden'] }
  const HUB_ON: View = { ...ON, host: STUDIO, devices: [LAPTOP], guests: [LAB] }
  const lines = () => [...document.querySelectorAll('#remote-settings .remote-device')]
  const type = (input: HTMLInputElement | null, value: string) => {
    if (!input) throw new Error('no field')
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const ticks = () => [...document.querySelectorAll<HTMLInputElement>('#remote-settings .remote-project input')]
  const tickNames = () => ticks().map((input) => input.closest('label')?.querySelector('.settings-row-label')?.textContent)

  it('says what each Mac sees: everything, or its projects, with Change projects for a guest only', async () => {
    bridge(HUB_ON)
    await draw()
    const [laptop, lab] = lines()
    expect(laptop?.querySelector('.remote-device-scope')?.textContent).toBe('Sees everything')
    expect(lab?.querySelector('.remote-device-label')?.textContent).toBe('lab')
    expect(lab?.querySelector('.remote-device-scope')?.textContent).toBe('Sees garden')
    expect(lab?.querySelector('.remote-device-when')?.textContent).toMatch(/^friend@example\.com · paired /)
    expect(button('Change projects', laptop!)).toBeNull()
    expect(button('Change projects', lab!)).not.toBeNull()
    expect(lab?.querySelector('button[aria-label="Remove lab"]')).not.toBeNull()
    expect(button('Add someone else’s Mac')?.disabled).toBe(false)
  })

  it('a guest that sees nothing says so', async () => {
    bridge({ ...HUB_ON, guests: [{ ...LAB, projects: [] }, { ...LAB, id: C, label: 'shed', projects: ['garden', 'kitchen'] }] })
    await draw()
    expect(lines().map((li) => li.querySelector('.remote-device-scope')?.textContent)).toEqual(['Sees everything', 'Sees nothing right now', 'Sees garden, kitchen'])
  })

  it('Add someone else’s Mac: their account, then their projects, then the code for that account only', async () => {
    const api = bridge(HUB_ON)
    await draw()
    click(button('Add someone else’s Mac'))
    await settle()
    expect(text('.remote-guest-title')).toBe('Add someone else’s Mac')
    expect(text('.remote-guest-step')).toBe('Step 1 of 3')
    expect(text('label[for="remote-guest-account"]')).toBe('Their Tailscale account')
    expect(text('.remote-guest-note')).toBe('First, in Tailscale, share studio with this account.')
    expect(sw()).toBeNull()
    click(button('Next'))
    await settle()
    expect(text('.remote-guest-message')).toBe('Enter their Tailscale account, like name@example.com.')
    type($<HTMLInputElement>('#remote-guest-account'), 'friend@example.com')
    click(button('Next'))
    await settle()
    expect(text('.remote-guest-step')).toBe('Step 2 of 3')
    expect(text('.remote-guest-ask')).toBe('Which projects can friend@example.com see?')
    expect(tickNames()).toEqual(['garden', 'kitchen'])
    expect(ticks().map((input) => input.checked)).toEqual([false, false])
    expect(text('.remote-guest-note')).toBe('Someone else’s Mac sees only the projects you pick. Their answers reach your agents in those projects, and those agents can still do anything on this Mac.')
    click(button('Next'))
    await settle()
    expect(text('.remote-guest-message')).toBe('Pick at least one project.')
    expect(api.addGuest).not.toHaveBeenCalled()
    // Back keeps what was typed
    click(button('Back'))
    await settle()
    expect($<HTMLInputElement>('#remote-guest-account')?.value).toBe('friend@example.com')
    click(button('Next'))
    await settle()
    click(ticks()[0]!)
    click(button('Next'))
    await settle()
    expect(api.addGuest).toHaveBeenCalledWith('friend@example.com', ['garden'])
    expect(text('.remote-guest-step')).toBe('Step 3 of 3')
    expect(text('.remote-guest-sees')).toBe('friend@example.com will see garden')
    expect(text('.remote-code')).toBe(CODE)
    expect(text('.remote-code-address')).toBe(`Address: https://${STUDIO}`)
    expect(text('.remote-code-time')).toBe('Time left: 10:00')
    expect(text('.remote-code-help')).toBe('On their Mac: Settings → Macs → Connect to another Mac. The code works once, for 10 minutes, and only for friend@example.com.')
    expect(button('Copy code')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(61_000)
    expect(text('.remote-code-time')).toBe('Time left: 8:59')
  })

  it('goes back to the list when the guest pairs, saying what it sees', async () => {
    const api = bridge({ ...HUB_ON, guests: [] })
    await draw()
    click(button('Add someone else’s Mac'))
    await settle()
    type($<HTMLInputElement>('#remote-guest-account'), 'friend@example.com')
    click(button('Next'))
    await settle()
    click(ticks()[0]!)
    click(button('Next'))
    await settle()
    api.set({ ...HUB_ON, digest: D2 })
    api.ping()
    await settle()
    expect(text('.remote-code')).toBeNull()
    expect(text('.remote-guest-title')).toBeNull()
    expect(text('.remote-add-message')).toBe('lab can now see garden.')
  })

  it('Cancel and the back link go back to Paired Macs', async () => {
    bridge(HUB_ON)
    await draw()
    for (const leave of ['Cancel', '← Paired Macs']) {
      click(button('Add someone else’s Mac'))
      await settle()
      click(button(leave))
      await settle()
      expect(text('.remote-guest-title')).toBeNull()
      expect(sw()).not.toBeNull()
    }
  })

  it('Change projects rewrites only that guest’s list, through main', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, projects: ['garden', 'old'] }] })
    await draw()
    click(button('Change projects', lines()[1]!))
    await settle()
    expect(text('.remote-guest-title')).toBe('Change what lab sees')
    // its own list, even a project this Inbox no longer has, so it can be taken away
    expect(tickNames()).toEqual(['garden', 'kitchen', 'old'])
    expect(ticks().map((input) => input.checked)).toEqual([true, false, true])
    click(ticks()[0]!)
    click(ticks()[1]!)
    click(button('Save'))
    await settle()
    expect(api.setGuestProjects).toHaveBeenCalledWith(B, ['kitchen', 'old'])
    expect(text('.remote-guest-title')).toBeNull()
    expect(lines()[1]?.querySelector('.remote-device-scope')?.textContent).toBe('Sees kitchen, old')
  })

  it('Change projects may empty the list: the guest then sees nothing', async () => {
    const api = bridge(HUB_ON)
    await draw()
    click(button('Change projects', lines()[1]!))
    await settle()
    click(ticks()[0]!)
    click(button('Save'))
    await settle()
    expect(api.setGuestProjects).toHaveBeenCalledWith(B, [])
    expect(lines()[1]?.querySelector('.remote-device-scope')?.textContent).toBe('Sees nothing right now')
  })
})

// Task 4.2 (shared project): the owner names each guest and himself, and lets a named guest's agents work in a
// shared project. A name saves on Enter or its small Save button, as the desk command does; never when the field is
// left (fix round 1): a stray blur, switching apps, must not send a half-typed or emptied name.
describe('a shared project on the owner\u2019s Mac: names and agents', () => {
  const STUDIO = 'studio.tail1234.ts.net'
  const C = 'cccccccccccccccc'
  const LAB = { id: B, label: 'lab', pairedAt: '2026-12-05T09:00:00.000Z', account: 'friend@example.com', projects: ['garden', 'kitchen'], name: null, agents: [] }
  const HUB_ON: View = { ...ON, host: STUDIO, devices: [LAPTOP], guests: [LAB], ownerName: null }
  const guestName = () => $<HTMLInputElement>(`#remote-guest-name-${B}`)
  const ownerName = () => $<HTMLInputElement>('#remote-owner-name')
  const enter = (input: HTMLInputElement | null) => {
    if (!input) throw new Error('no field')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  }
  const agentSwitches = () => [...document.querySelectorAll<HTMLInputElement>('#remote-settings .remote-agents input[type="checkbox"]')]
  const switchLabel = (input: HTMLInputElement) => input.closest('label')?.querySelector('.settings-row-label')?.textContent
  // the name hint; the risk line (PR 4, F6) is its own
  const switchHint = (input: HTMLInputElement) => input.closest('label')?.querySelector('.settings-row-hint:not(.remote-risk)')?.textContent ?? null

  it('with no guest paired, nothing is added: no name field, no switch, the paired Mac\u2019s line as before', async () => {
    for (const view of [{ ...HUB_ON, guests: [] }, { ...ON, devices: [LAPTOP] }, OFF]) {
      bridge(view)
      await draw()
      expect(document.querySelectorAll('#remote-settings input[type="text"]')).toHaveLength(0)
      expect($('.remote-guest-share')).toBeNull()
      expect($('#remote-owner-name')).toBeNull()
      expect(document.querySelector('#remote-settings')?.textContent).not.toMatch(/Your name|agents work in/)
      for (const li of document.querySelectorAll('#remote-settings .remote-device')) {
        expect([...li.children].map((el) => el.className || el.tagName)).toEqual(['remote-device-label', 'remote-device-scope', 'remote-device-when', 'BUTTON'])
      }
      document.body.replaceChildren()
    }
  })

  it('a guest gets a Name field, and Your name shows while one is paired; each saves on Enter, once', async () => {
    const api = bridge(HUB_ON)
    await draw()
    expect(text(`label[for="remote-guest-name-${B}"]`)).toBe('Name')
    expect(text('label[for="remote-owner-name"]')).toBe('Your name')
    expect(guestName()?.value).toBe('')
    expect(guestName()?.maxLength).toBe(40)
    // the paired Mac of the owner's own gets no name field
    expect($(`#remote-guest-name-${A}`)).toBeNull()
    guestName()!.focus()
    typeInto(guestName(), '  Friend ')
    enter(guestName())
    await settle()
    expect(api.setGuestName).toHaveBeenCalledTimes(1)
    expect(api.setGuestName).toHaveBeenCalledWith(B, '  Friend ')
    expect(guestName()?.value).toBe('Friend')
    expect(document.activeElement).toBe(guestName())
    // Enter again with nothing changed sends nothing
    enter(guestName())
    await settle()
    expect(api.setGuestName).toHaveBeenCalledTimes(1)
    ownerName()!.focus()
    typeInto(ownerName(), 'Sam')
    enter(ownerName())
    await settle()
    expect(api.setOwnerName).toHaveBeenCalledWith('Sam')
    expect(ownerName()?.value).toBe('Sam')
  })

  it('each name field has a small Save button that saves it', async () => {
    const api = bridge(HUB_ON)
    await draw()
    const save = (id: string) => $<HTMLButtonElement>(`#${id}-save`)
    expect(save(`remote-guest-name-${B}`)?.textContent).toBe('Save')
    expect(save('remote-owner-name')?.textContent).toBe('Save')
    typeInto(guestName(), 'Friend')
    click(save(`remote-guest-name-${B}`))
    await settle()
    expect(api.setGuestName).toHaveBeenCalledWith(B, 'Friend')
    expect(guestName()?.value).toBe('Friend')
    typeInto(ownerName(), 'Sam')
    click(save('remote-owner-name'))
    await settle()
    expect(api.setOwnerName).toHaveBeenCalledWith('Sam')
    // Save with nothing changed sends nothing
    click(save('remote-owner-name'))
    await settle()
    expect(api.setOwnerName).toHaveBeenCalledTimes(1)
  })

  it('leaving a field saves nothing, half-typed or emptied, and what was typed stays', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, name: 'Friend', agents: ['garden'] }], ownerName: 'Sam' })
    await draw()
    guestName()!.focus()
    typeInto(guestName(), 'Fri')
    // switching to another app blurs the field
    guestName()!.blur()
    ownerName()!.focus()
    typeInto(ownerName(), '')
    guestName()!.focus()
    await settle()
    expect(api.setGuestName).not.toHaveBeenCalled()
    expect(api.setOwnerName).not.toHaveBeenCalled()
    expect(guestName()?.value).toBe('Fri')
    expect(ownerName()?.value).toBe('')
  })

  it('pressing a switch after typing a name lands on that switch and saves no name', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, name: 'Friend' }] })
    await draw()
    ownerName()!.focus()
    typeInto(ownerName(), 'Sam')
    const target = agentSwitches()[0]!
    target.focus()
    click(target)
    await settle()
    expect(api.setOwnerName).not.toHaveBeenCalled()
    expect(api.setGuestAgents).toHaveBeenCalledWith(B, 'garden', true)
    expect(agentSwitches()[0]!.checked).toBe(true)
    expect(ownerName()?.value).toBe('Sam')
  })

  it('the name row keeps its label on the left and the field with its Save button together on the right', async () => {
    bridge(HUB_ON)
    await draw()
    for (const id of [`remote-guest-name-${B}`, 'remote-owner-name']) {
      const row = $(`#${id}`)!.closest('.remote-name-row')!
      expect([...row.children].map((el) => el.className)).toEqual(['settings-row-label', 'remote-name-field'])
      expect([...row.querySelector('.remote-name-field')!.children].map((el) => el.id)).toEqual([id, `${id}-save`])
    }
  })

  it('emptying the name of a guest whose agents work in a project asks first; Clear sends it', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, name: 'Friend', agents: ['garden'] }] })
    await draw()
    guestName()!.focus()
    typeInto(guestName(), '  ')
    enter(guestName())
    await settle()
    expect(api.setGuestName).not.toHaveBeenCalled()
    const confirm = document.querySelector<HTMLElement>(`[data-device="${B}"] .remote-guest-share .remote-confirm`)!
    expect(confirm.querySelector('p')?.textContent).toBe('Clear Friend’s name? Their agents stop working in your projects.')
    expect([...confirm.querySelectorAll('button')].map((el) => el.textContent)).toEqual(['Clear', 'Keep'])
    click(button('Clear', confirm))
    await settle()
    expect(api.setGuestName).toHaveBeenCalledWith(B, '  ')
    expect(document.querySelector('.remote-guest-share .remote-confirm')).toBeNull()
  })

  it('Keep puts the saved name back and sends nothing', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, name: 'Friend', agents: ['garden'] }] })
    await draw()
    typeInto(guestName(), '')
    click($(`#remote-guest-name-${B}-save`))
    await settle()
    click(button('Keep', document.querySelector('.remote-guest-share .remote-confirm')!))
    await settle()
    expect(api.setGuestName).not.toHaveBeenCalled()
    expect(document.querySelector('.remote-guest-share .remote-confirm')).toBeNull()
    expect(guestName()?.value).toBe('Friend')
    expect(document.activeElement).toBe(guestName())
  })

  it('emptying a name clears it', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, name: 'Friend' }], ownerName: 'Sam' })
    await draw()
    expect(guestName()?.value).toBe('Friend')
    expect(ownerName()?.value).toBe('Sam')
    guestName()!.focus()
    typeInto(guestName(), '')
    enter(guestName())
    await settle()
    expect(api.setGuestName).toHaveBeenCalledWith(B, '')
    expect(guestName()?.value).toBe('')
  })

  it('what is being typed survives main asking the page to draw again', async () => {
    const api = bridge(HUB_ON)
    await draw()
    guestName()!.focus()
    typeInto(guestName(), 'Fri')
    api.set({ ...HUB_ON, digest: D2 })
    api.ping()
    await settle()
    expect(guestName()?.value).toBe('Fri')
    expect(document.activeElement).toBe(guestName())
    expect(api.setGuestName).not.toHaveBeenCalled()
  })

  it('a refused name says so, and keeps what was typed', async () => {
    const api = bridge(HUB_ON)
    api.setGuestName.mockImplementationOnce(async () => ({ ok: false, reason: 'bad_name' }))
    await draw()
    guestName()!.focus()
    typeInto(guestName(), 'Friend')
    enter(guestName())
    await settle()
    expect(text('.remote-share-message')).toBe('Use a name of up to 40 characters.')
    expect(guestName()?.value).toBe('Friend')
  })

  it('one switch per shared project, off, and disabled with its hint until the guest has a name', async () => {
    bridge(HUB_ON)
    await draw()
    const [garden, kitchen] = agentSwitches()
    expect(agentSwitches().map(switchLabel)).toEqual(['Let lab’s agents work in garden', 'Let lab’s agents work in kitchen'])
    for (const input of [garden!, kitchen!]) {
      expect(input.checked).toBe(false)
      expect(input.disabled).toBe(true)
      expect(input.getAttribute('role')).toBe('switch')
      expect(switchHint(input)).toBe('Give lab a name first.')
    }
  })

  it('named, the switch is on offer: on and off go to main for that guest and project', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, name: 'Friend' }] })
    await draw()
    expect(agentSwitches().map(switchLabel)).toEqual(['Let Friend’s agents work in garden', 'Let Friend’s agents work in kitchen'])
    expect(agentSwitches().map((input) => [input.disabled, switchHint(input)])).toEqual([[false, null], [false, null]])
    click(agentSwitches()[0])
    await settle()
    expect(api.setGuestAgents).toHaveBeenCalledWith(B, 'garden', true)
    expect(agentSwitches().map((input) => input.checked)).toEqual([true, false])
    click(agentSwitches()[0])
    await settle()
    expect(api.setGuestAgents).toHaveBeenLastCalledWith(B, 'garden', false)
    expect(agentSwitches()[0]!.checked).toBe(false)
  })

  it('a refused switch stays off and says why under that guest', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, name: 'Friend' }, { ...LAB, id: C, label: 'shed', name: 'Robin', projects: ['garden'] }] })
    api.setGuestAgents.mockImplementationOnce(async () => ({ ok: false, reason: 'old_sessions', count: 2 }))
    await draw()
    click(agentSwitches()[0])
    await settle()
    expect(agentSwitches()[0]!.checked).toBe(false)
    const messages = [...document.querySelectorAll('#remote-settings .remote-share-message')]
    expect(messages.map((p) => [p.closest('.remote-device')?.getAttribute('data-device'), p.textContent])).toEqual([[B, '2 sessions in garden run an older Agent Inbox. Restart them first.']])
    expect(messages[0]?.getAttribute('role')).toBe('status')
  })

  it('a switch that is on can always be turned off, a name or not', async () => {
    const api = bridge({ ...HUB_ON, guests: [{ ...LAB, agents: ['garden'] }] })
    await draw()
    expect(agentSwitches()[0]!.checked).toBe(true)
    expect(agentSwitches()[0]!.disabled).toBe(false)
    click(agentSwitches()[0])
    await settle()
    expect(api.setGuestAgents).toHaveBeenCalledWith(B, 'garden', false)
  })
})

// PR 4 final review, F5: the owner's page asks /api/version once per person it has no name for, so a
// friend who asked before being named read "a friend" until some later read. Saving a name reads it
// again, and the new name shows on the next paint.
describe('a name saved on the owner’s Mac shows on the page at once', () => {
  const LAB = { id: B, label: 'lab', pairedAt: '2026-12-05T09:00:00.000Z', account: 'friend@example.com', projects: ['garden'], name: null, agents: [] }
  // release 6 (L6): a line names no person; the card in front names them in its Details
  const who = (id: string) => row(id)?.querySelector('.nrow-card .card-who')?.textContent ?? null

  it('a guest’s name, and the owner’s own', async () => {
    db = freshDb()
    const friend = upsertPerson(db, 'friend@example.com', null)
    const theirs = insertItem(db, { project: 'garden', stream: `${friend}/main`, agent: 'claude-code', person: friend, kind: 'question', title: 'Which seeds?' })
    insertItem(db, { project: 'garden', stream: '', agent: 'claude-code', kind: 'question', title: 'Which pots?' })
    const api = bridge({ ...ON, guests: [LAB] })
    // as main writes remote.json and the viewer's next status read syncs the names into the database
    api.setGuestName.mockImplementation(async (id: string, name: string) => {
      api.set({ ...api.current(), guests: [{ ...LAB, id, name }] })
      upsertPerson(db!, 'friend@example.com', name)
      return { ok: true, voidedCode: false }
    })
    api.setOwnerName.mockImplementation(async (name: string) => {
      api.set({ ...api.current(), ownerName: name })
      setOwnerName(db!, name)
      return { ok: true, voidedCode: false }
    })
    let versionReads = 0
    await bootApp(db, {
      interceptFetch: async (input, _init, next) => {
        if (String(input) === '/api/version') versionReads += 1
        return next()
      },
    })
    await pollTick()
    await settle()
    click(row(theirs))
    await settle()
    expect(who(theirs)).toBe('a friend · Claude Code')
    await pollTick()
    await settle()
    expect(who(theirs), 'no later poll reads the names again by itself').toBe('a friend · Claude Code')
    typeInto(document.querySelector<HTMLInputElement>(`#remote-guest-name-${B}`), 'Friend')
    click(document.querySelector(`#remote-guest-name-${B}-save`))
    await settle()
    await settle()
    expect(api.setGuestName).toHaveBeenCalledWith(B, 'Friend')
    expect(who(theirs)).toBe('Friend · Claude Code')
    // the owner's own name is read again too (the owner's page draws itself as "You", so the read is the proof)
    const before = versionReads
    typeInto(document.querySelector<HTMLInputElement>('#remote-owner-name'), 'Sam')
    click(document.querySelector('#remote-owner-name-save'))
    await settle()
    await settle()
    expect(api.setOwnerName).toHaveBeenCalledWith('Sam')
    expect(versionReads).toBe(before + 1)
  })
})

// PR 4 picture fixes: the clear-name question names the person, and both name fields' Save is the same bordered button
describe('the name fields, as the pictures showed them', () => {
  const LAPTOP_GUEST = { id: B, label: 'laptop', pairedAt: '2026-12-05T09:00:00.000Z', account: 'friend@example.com', projects: ['garden'], name: 'Friend', agents: ['garden'] }

  it('emptying the name of a guest named Friend on a Mac labelled laptop asks about Friend, not laptop', async () => {
    bridge({ ...ON, guests: [LAPTOP_GUEST], ownerName: 'Sam' })
    await draw()
    typeInto($<HTMLInputElement>(`#remote-guest-name-${B}`), '')
    click($(`#remote-guest-name-${B}-save`))
    await settle()
    expect($('.remote-guest-share .remote-confirm p')?.textContent).toBe('Clear Friend’s name? Their agents stop working in your projects.')
  })

  it('both Saves are the same bordered button, and the field can shrink', async () => {
    const { attachStylesheet } = await import('./harness.js')
    attachStylesheet()
    bridge({ ...ON, guests: [LAPTOP_GUEST], ownerName: 'Sam' })
    await draw()
    const saves = [$(`#remote-guest-name-${B}-save`)!, $('#remote-owner-name-save')!]
    expect(saves.map((el) => el.className)).toEqual(['remote-name-save', 'remote-name-save'])
    const look = (el: Element) => {
      const s = getComputedStyle(el)
      return [s.borderTopStyle, s.borderTopWidth, s.paddingTop, s.paddingLeft, s.backgroundColor, s.fontWeight]
    }
    expect(look(saves[0]!)).toEqual(look(saves[1]!))
    // jsdom drops a border shorthand that holds a token, so the border is read from the rules that match
    for (const save of saves) {
      expect(getComputedStyle(save).fontWeight).toBe('400')
      const borders = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
        .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && save.matches(rule.selectorText) && rule.style.cssText.includes('border'))
      expect(borders.at(-1)?.style.getPropertyValue('border')).toMatch(/^1px solid/)
    }
    for (const field of document.querySelectorAll('#remote-settings .remote-name-field')) expect(getComputedStyle(field).minWidth).toBe('0px')
    for (const input of document.querySelectorAll('#remote-settings .remote-name-row input')) {
      expect(getComputedStyle(input).minWidth).toBe('0px')
      expect(getComputedStyle(input).flexShrink).toBe('1')
    }
  })
})
