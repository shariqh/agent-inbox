// #787 All view, PR 1: the hub routes main's channel may read and write (electron/all-channel.cjs).
import { describe, expect, it } from 'vitest'
import allChannelModule from '../electron/all-channel.cjs'
import { remoteRouteAllowed } from '../src/viewer-remote.js'

const { ALL_ROUTES, RELEASE_FLOOR, routeFor } = allChannelModule

const GETS = [
  '/api/items', '/api/items/history',
  '/api/boards', '/api/boards/tags', '/api/boards/plans',
  '/api/boards/archived', '/api/boards/archived/summary', '/api/boards/archived/plans',
  '/api/activity', '/api/activity/history', '/api/links', '/api/issues', '/api/messages', '/api/projects/closed',
  '/api/chats', '/api/usage',
]
const POSTS = [
  ...['resolve', 'acknowledge', 'dismiss', 'annotate', 'reply', 'snooze', 'stop-waiting', 'later'].map((action) => `/api/items/:id/${action}`),
  '/api/boards/:id/archive', '/api/boards/:id/unarchive',
  ...['annotate', 'snooze', 'stop-waiting', 'later', 'handled'].map((action) => `/api/boards/:id/rows/:rowId/${action}`),
  '/api/projects/close', '/api/projects/reopen',
  '/api/sessions/:session/messages', '/api/messages/:id/withdraw',
]
const KEYS = [...GETS.map((path) => `GET ${path}`), ...POSTS.map((path) => `POST ${path}`)]

const FLOORS: Record<string, string> = Object.fromEntries(KEYS.map((key) => [key, '2.12.0']))
FLOORS['GET /api/boards/tags'] = '2.25.2'
FLOORS['GET /api/boards/plans'] = '2.25.2'
FLOORS['GET /api/chats'] = '2.12.0'
FLOORS['GET /api/usage'] = '3.9.0'

const fill = (path: string) => path.replace(/:[A-Za-z]+/g, 'x')

describe('the All channel route table', () => {
  it('every route is on the hub’s REMOTE_ROUTES', () => {
    for (const route of ALL_ROUTES) expect(remoteRouteAllowed(route.method, fill(route.path)), route.key).toBe(true)
  })

  it('lists exactly release 2’s routes', () => {
    expect(ALL_ROUTES.map((route) => route.key)).toEqual(KEYS)
    expect(GETS).toHaveLength(16)
    expect(POSTS).toHaveLength(19)
    for (const route of ALL_ROUTES) expect(route.key).toBe(`${route.method} ${route.path}`)
  })

  it('pins each floor', () => {
    expect(Object.fromEntries(ALL_ROUTES.map((route) => [route.key, route.floor]))).toEqual(FLOORS)
    expect(RELEASE_FLOOR).toBe('2.25.2')
    expect(Object.fromEntries(ALL_ROUTES.map((route) => [route.key, { ...route.queryFloors }]))).toEqual({
      ...Object.fromEntries(KEYS.map((key) => [key, {}])),
      'GET /api/chats': { usage: '3.9.0' },
      'GET /api/usage': { end_ms: '3.15.0' },
    })
  })

  it('pins the deadlines', () => {
    expect(Object.fromEntries(ALL_ROUTES.map((route) => [route.key, route.deadlineMs])))
      .toEqual(Object.fromEntries(KEYS.map((key) => [key, key === 'GET /api/usage' ? 11_000 : 4_500])))
  })

  it('names the query each route may carry, and no scope anywhere', () => {
    const queries = Object.fromEntries(ALL_ROUTES.filter((route) => route.query.length > 0).map((route) => [route.key, [...route.query]]))
    expect(queries).toEqual({
      'GET /api/boards/plans': ['ids'],
      'GET /api/boards/archived/plans': ['ids'],
      'GET /api/activity/history': ['since_ms', 'project'],
      'GET /api/chats': ['all', 'usage'],
      'GET /api/usage': ['range', 'end_ms'],
    })
  })

  it('refuses what is not in the table', () => {
    expect(routeFor('GET /api/version', {}, {})).toBeNull()
    expect(routeFor('POST /api/launches/:id/stop', { id: 'x' }, {})).toBeNull()
    expect(routeFor('GET /api/items', {}, { scope: 'attention' })).toBeNull()
    expect(routeFor('GET /api/items/', {}, {})).toBeNull()
    expect(routeFor('toString', {}, {})).toBeNull()
    expect(routeFor('GET /api/chats', {}, { all: '0' })).toBeNull()
    expect(routeFor('GET /api/chats', {}, { usage: 'true' })).toBeNull()
    expect(routeFor('GET /api/chats', {}, { scope: 'attention' })).toBeNull()
    expect(routeFor('GET /api/usage', {}, { range: '1h' })).toBeNull()
    expect(routeFor('GET /api/usage', {}, { end_ms: '1.5' })).toBeNull()
    expect(routeFor('GET /api/usage', {}, { end_ms: '1'.repeat(16) })).toBeNull()
  })

  it('refuses a bad parameter or query', () => {
    expect(routeFor('POST /api/items/:id/reply', { id: '../x' }, {})).toBeNull()
    expect(routeFor('POST /api/items/:id/reply', { id: 'a/b' }, {})).toBeNull()
    expect(routeFor('POST /api/items/:id/reply', { id: '' }, {})).toBeNull()
    expect(routeFor('POST /api/items/:id/resolve', { id: '.' }, {})).toBeNull()
    expect(routeFor('POST /api/items/:id/resolve', { id: '..' }, {})).toBeNull()
    expect(routeFor('POST /api/sessions/:session/messages', { session: '..' }, {})).toBeNull()
    expect(routeFor('POST /api/items/:id/resolve', { id: '...' }, {})).toEqual({ path: '/api/items/.../resolve' })
    expect(routeFor('POST /api/items/:id/reply', { id: 'a'.repeat(201) }, {})).toBeNull()
    expect(routeFor('POST /api/items/:id/reply', {}, {})).toBeNull()
    expect(routeFor('POST /api/items/:id/reply', { id: 'x', other: 'y' }, {})).toBeNull()
    expect(routeFor('POST /api/boards/:id/rows/:rowId/handled', { id: 'b' }, {})).toBeNull()
    expect(routeFor('GET /api/boards/plans', {}, { ids: Array.from({ length: 51 }, (_, i) => `p${i}`).join(',') })).toBeNull()
    expect(routeFor('GET /api/boards/plans', {}, { ids: '' })).toBeNull()
    expect(routeFor('GET /api/boards/plans', {}, { ids: 'a,,b' })).toBeNull()
    expect(routeFor('GET /api/activity/history', {}, { since_ms: '-1' })).toBeNull()
    expect(routeFor('GET /api/activity/history', {}, { since_ms: '1'.repeat(16) })).toBeNull()
    expect(routeFor('GET /api/activity/history', {}, { project: '' })).toBeNull()
    expect(routeFor('GET /api/activity/history', {}, { project: 'g'.repeat(201) })).toBeNull()
    expect(routeFor('GET /api/activity/history', {}, { project: 'gar\nden' })).toBeNull()
    expect(routeFor('GET /api/activity/history', {}, { project: 'a\uD800' })).toBeNull()
  })

  it('builds the hub-relative path', () => {
    expect(routeFor('GET /api/boards/plans', {}, { ids: 'a,b' })).toEqual({ path: '/api/boards/plans?ids=a,b' })
    expect(routeFor('GET /api/boards/plans', {}, { ids: Array.from({ length: 50 }, (_, i) => `p${i}`).join(',') })).not.toBeNull()
    expect(routeFor('GET /api/items', {}, {})).toEqual({ path: '/api/items' })
    expect(routeFor('POST /api/boards/:id/rows/:rowId/handled', { id: 'b-1', rowId: 'r.2' }, {})).toEqual({ path: '/api/boards/b-1/rows/r.2/handled' })
    expect(routeFor('GET /api/activity/history', {}, { project: 'my garden & co', since_ms: '1700000000000' }))
      .toEqual({ path: '/api/activity/history?since_ms=1700000000000&project=my%20garden%20%26%20co' })
    expect(routeFor('GET /api/usage', {}, { range: '24h', end_ms: '1766397600000' })).toEqual({ path: '/api/usage?range=24h&end_ms=1766397600000' })
    expect(routeFor('GET /api/chats', {}, { all: '1', usage: '1' })).toEqual({ path: '/api/chats?all=1&usage=1' })
  })
})
