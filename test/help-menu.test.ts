// test/help-menu.test.ts — the Help menu's items and the View menu, built without Electron.
import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'

const { HELP_ITEMS, helpMenuTemplate, viewMenuTemplate } = createRequire(import.meta.url)('../electron/help-menu.cjs') as typeof import('../electron/help-menu.cjs')

describe('the Help menu', () => {
  it('lists the guide, the keyboard shortcuts, what agents are told and the logs, in that order', () => {
    expect(HELP_ITEMS).toEqual([['guide', 'Agent Inbox Guide'], ['keyboard', 'Keyboard shortcuts'], ['told', 'What agents are told'], ['logs', 'Logs']])
    const menu = helpMenuTemplate(() => {})
    expect(menu.role).toBe('help')
    expect(menu.label).toBe('Help')
    expect(menu.submenu.map((item) => item.label)).toEqual(['Agent Inbox Guide', 'Keyboard shortcuts', 'What agents are told', 'Logs'])
    expect(menu.submenu.map((item) => item.id)).toEqual(['help-guide', 'help-keyboard', 'help-told', 'help-logs'])
  })

  it('each item opens its own target', () => {
    const open = vi.fn()
    for (const item of helpMenuTemplate(open).submenu) item.click()
    expect(open.mock.calls).toEqual([['guide'], ['keyboard'], ['told'], ['logs']])
  })
})

describe('the View menu', () => {
  const roles = (menu: { submenu: Array<{ role?: string }> }) => menu.submenu.map((item) => item.role)

  it('has Toggle Developer Tools only in a developer build', () => {
    expect(roles(viewMenuTemplate({ developer: false, hubItems: [], zoomItems: null }))).not.toContain('toggleDevTools')
    expect(roles(viewMenuTemplate({ developer: true, hubItems: [], zoomItems: null }))).toContain('toggleDevTools')
  })

  it('keeps reload, the zoom roles and full screen, with the roles for zoom when no items are given', () => {
    const menu = viewMenuTemplate({ developer: false, hubItems: [], zoomItems: null })
    expect(menu.label).toBe('View')
    expect(roles(menu).filter(Boolean)).toEqual(['reload', 'forceReload', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen'])
  })

  it('puts the Mac items first and its own zoom items in place of the roles', () => {
    const hub = { label: 'This Mac', type: 'radio' }
    const zoom = [{ label: 'Actual Size' }, { label: 'Zoom In' }, { label: 'Zoom Out' }]
    const menu = viewMenuTemplate({ developer: true, hubItems: [hub], zoomItems: zoom })
    expect(menu.submenu[0]).toBe(hub)
    expect(menu.submenu[1]).toEqual({ type: 'separator' })
    expect(menu.submenu).toEqual(expect.arrayContaining(zoom))
    expect(roles(menu)).not.toContain('zoomIn')
    expect(roles(menu).filter(Boolean)).toEqual(['reload', 'forceReload', 'toggleDevTools', 'togglefullscreen'])
  })
})
