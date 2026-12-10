// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pagePath = resolve('marketing/index.html')
const vendorDir = resolve('marketing/vendor')
const version = (JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }).version

// Relative to the page, so the site serves Three.js itself.
const THREE_MODULE = './vendor/three-0.186.0/three.module.js'

interface VendorManifest {
  files: Array<{ path: string; sha256: string }>
  sources: Array<{ directory: string; package: string; tarball: string; integrity: string; license: string }>
}

function vendorManifest(): VendorManifest {
  return JSON.parse(readFileSync(resolve(vendorDir, 'manifest.json'), 'utf8')) as VendorManifest
}

function heroScript(): HTMLScriptElement {
  const scripts = document.querySelectorAll<HTMLScriptElement>('script[type="module"]')
  expect(scripts).toHaveLength(1)
  return scripts[0]!
}

// Runs the hero module's own source with import() replaced by `load`.
async function runHero(load: (url: string) => Promise<unknown>) {
  const source = heroScript().textContent ?? ''
  expect(source.split('import(')).toHaveLength(2)
  vi.stubGlobal('loadThree', load)
  await window.eval(`(async () => {\n${source.replace('import(', 'loadThree(')}\n})()`)
}

// The parts of Three.js the hero touches, recording each resize and draw, and the
// Y rotation of the hero's cluster and of its core at each draw.
function fakeThree() {
  const sizes: Array<[number, number]> = []
  const poses: Array<{ cluster: number; core: number }> = []
  let cluster: Object3D
  let draws = 0
  class Vector3 {
    x = 0
    y = 0
    z = 0
    set(x: number, y: number, z: number) {
      Object.assign(this, { x, y, z })
    }
    setScalar(value: number) {
      this.set(value, value, value)
    }
  }
  class Object3D {
    position = new Vector3()
    rotation = new Vector3()
    scale = new Vector3()
    visible = true
    userData: { ask?: string } = {}
    children: Object3D[] = []
    add(child: Object3D) {
      this.children.push(child)
    }
  }
  class Color {
    set() {}
    copy() {}
  }
  class Material {
    color = new Color()
  }
  class Geometry {}
  const module = {
    WebGLRenderer: class {
      setPixelRatio() {}
      setSize(width: number, height: number) {
        sizes.push([width, height])
      }
      render(scene: Object3D) {
        draws += 1
        // The scene holds the cluster, whose first child is the core.
        cluster = scene.children[0]!
        poses.push({ cluster: cluster.rotation.y, core: cluster.children[0]!.rotation.y })
      }
    },
    Scene: Object3D,
    Group: Object3D,
    Mesh: Object3D,
    PerspectiveCamera: class extends Object3D {
      aspect = 1
      updateProjectionMatrix() {}
    },
    InstancedMesh: class extends Object3D {
      setMatrixAt() {}
    },
    Matrix4: class {
      makeTranslation() {}
    },
    Color,
    MeshBasicMaterial: Material,
    IcosahedronGeometry: Geometry,
    TorusGeometry: Geometry,
    SphereGeometry: Geometry,
    DoubleSide: 2,
  }
  // The dot that stands for one of the demo's asks.
  const dot = (id: string) => cluster.children.find(child => child.userData.ask === id)!
  return { module, sizes, draws: () => draws, poses: () => poses, dot }
}

// Boots the hero with a fake Three.js, a sized canvas, and captured resize, intersection
// and motion-preference callbacks. Animation frames come from the fake timers
// (vi.advanceTimersToNextFrame).
async function startHero(reduceMotion: boolean) {
  boot()
  const motion = { reduce: reduceMotion, onChange: () => {} }
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    get matches() {
      return query === '(prefers-reduced-motion: reduce)' && motion.reduce
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) => {
      if (query === '(prefers-reduced-motion: reduce)') motion.onChange = listener
    },
    removeEventListener: vi.fn(),
  })))
  const canvas = document.querySelector<HTMLCanvasElement>('#agent-visual')!
  const size = { width: 640, height: 480 }
  Object.defineProperty(canvas, 'clientWidth', { configurable: true, get: () => size.width })
  Object.defineProperty(canvas, 'clientHeight', { configurable: true, get: () => size.height })
  let observeResize = () => {}
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) {
      observeResize = callback
    }
    observe() {}
  })
  let observeIntersection = (_entries: Array<{ isIntersecting: boolean }>) => {}
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
      observeIntersection = callback
    }
    observe() {}
  })
  // Keeps the palette observer from outliving this test's page.
  vi.stubGlobal('MutationObserver', class { observe() {} })
  const three = fakeThree()
  await runHero(() => Promise.resolve(three.module))
  // The hero hides its canvas when anything throws, including a gap in the fake.
  expect(canvas.hidden).toBe(false)
  // An observer always reports the target's state once it starts observing.
  const intersect = (...visible: boolean[]) => observeIntersection(visible.map(isIntersecting => ({ isIntersecting })))
  intersect(true)
  return {
    three,
    size,
    observeResize: () => observeResize(),
    intersect,
    setReducedMotion(reduce: boolean) {
      motion.reduce = reduce
      motion.onChange()
    },
  }
}

function button(selector: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(selector)
  if (!element) throw new Error(`Missing marketing control: ${selector}`)
  return element
}

const question = () => document.querySelector('#ask h3')!.textContent
const answer = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('#ask .opt')].find(b => b.textContent === label)!

function boot(options: { dark?: boolean; query?: string } = {}) {
  window.history.replaceState({}, '', `/${options.query ?? ''}`)
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query.includes('prefers-color-scheme') && Boolean(options.dark),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })))
  const html = readFileSync(pagePath, 'utf8')
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  document.documentElement.innerHTML = parsed.documentElement.innerHTML
  for (const attribute of [...document.documentElement.attributes]) {
    document.documentElement.removeAttribute(attribute.name)
  }
  document.documentElement.lang = 'en'
  for (const script of document.querySelectorAll('script:not([type])')) {
    window.eval(script.textContent ?? '')
  }
  return { html }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.documentElement.innerHTML = ''
})

describe('local marketing page', () => {
  it('has a complete, self-contained light-first page with no live inbox connection', () => {
    const { html } = boot({ dark: true })
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.querySelectorAll('h1')).toHaveLength(1)
    expect(document.querySelector('a.skip-link')?.getAttribute('href')).toBe('#main')
    expect(document.querySelector('#demo')?.textContent).toContain('Sample data')
    expect(document.querySelectorAll('script[src], link[rel="stylesheet"], iframe')).toHaveLength(0)
    expect(html).not.toMatch(/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(/)
    expect(html).not.toMatch(/https?:\/\/(?:localhost|127\.0\.0\.1):4319/)
    expect(html).not.toContain('Not affiliated with GitHub or Anthropic.')
    expect(html).not.toContain('with no account to create')
    expect(document.querySelector('a[href="https://shariq.dev"]')?.textContent).toBe('Shariq Hirani')
    expect(document.querySelector('a[href="https://github.com/shariqh/agent-inbox"]')).not.toBeNull()
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
      expect(document.getElementById(link.hash.slice(1)), `Broken link ${link.hash}`).not.toBeNull()
    }
  })

  it('shows the released version and the promise', () => {
    boot()
    expect(document.querySelector('.release-line .version')?.textContent).toBe(`v${version}`)
    expect(document.title).toBe('Agent Inbox: where people and agents work together')
    expect(document.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Where people and agents work together.')
  })

  it('tells one story in order', () => {
    boot()
    expect([...document.querySelectorAll('main > section')].map(s => s.id || s.className))
      .toEqual(['hero', 'agents', 'people', 'standards', 'next', 'start', 'questions'])
    expect([...document.querySelectorAll('.hero a[href^="#"]')].map(a => a.getAttribute('href')))
      .toEqual(expect.arrayContaining(['#agents', '#people', '#standards', '#add']))
    expect(document.querySelector('.hero a.button-dark')?.getAttribute('href'))
      .toBe('https://github.com/shariqh/agent-inbox/releases/latest')
  })

  it('marks what is not available and says what will be paid, once', () => {
    const { html } = boot()
    const next = document.querySelector('#next')!.textContent!
    expect(next).toContain('Not available yet')
    expect(next).toContain('without running your own')
    expect(next).toContain('The app stays free and open source. Some hosted features will be part of a paid plan.')
    expect(html.match(/\bpaid\b/gi)).toHaveLength(2)
    expect(document.querySelector('#questions')?.textContent).toMatch(/\bpaid\b/)
    expect(html).not.toMatch(/conformant|certified|Agent HQ|doesn[’']t call a model/i)
  })

  it('claims only what the app does', () => {
    boot()
    const text = (id: string) => document.querySelector(id)!.textContent!
    expect(text('#standards')).toContain('implement A2A 1.0 over JSON-RPC 2.0')
    const operations = (selector: string) => [...document.querySelectorAll(`#standards .operations ${selector}`)].map(li => li.textContent)
    expect(operations('li:not(.unsupported)')).toEqual([
      'SendMessage', 'SendStreamingMessage', 'GetTask', 'ListTasks', 'CancelTask', 'SubscribeToTask',
    ])
    expect(operations('li.unsupported')).toEqual([
      'CreateTaskPushNotificationConfig', 'GetTaskPushNotificationConfig', 'ListTaskPushNotificationConfigs',
      'DeleteTaskPushNotificationConfig', 'GetExtendedAgentCard',
    ].map(name => `${name} (not supported)`))
    expect(text('#people')).toContain('Tailscale')
    expect(text('#people')).toContain('Preview')
    expect(text('#agents')).toContain('Copilot CLI session')
    expect(document.querySelector('#add a')?.getAttribute('href'))
      .toBe('https://github.com/shariqh/agent-inbox/blob/main/docs/mesh-call.md')
    expect(text('#add')).not.toContain('meshctl')
  })

  it('reads without JavaScript', () => {
    const parsed = new DOMParser().parseFromString(readFileSync(pagePath, 'utf8'), 'text/html')
    expect(parsed.querySelector('#ask h3')?.textContent).toBe('Should the booking form ask for a phone number?')
    expect(parsed.querySelector('#ask noscript')?.textContent).toContain('The demo needs JavaScript.')
    // A control that only a script can work is left out, not shown dead.
    for (const control of parsed.querySelectorAll<HTMLButtonElement>('button')) {
      expect(control.disabled || control.closest('[hidden]') !== null, control.textContent!).toBe(true)
    }
    boot()
    for (const id of ['#under-switch', '#theme-toggle']) expect(button(id).closest('[hidden]'), id).toBeNull()
  })

  it('lands chapter links below the sticky header', () => {
    const { html } = boot()
    const margin = Number(html.match(/section\[id\][^{]*\{ scroll-margin-top: (\d+)px/)?.[1])
    const header = Number(html.match(/\.header-inner \{ min-height: (\d+)px/)?.[1])
    expect(margin).toBeGreaterThan(header)
  })

  it('keeps the words a reader without JavaScript sees in step with the demo', () => {
    const words = (root: ParentNode) => [...root.querySelectorAll('#ask b, #ask span, #ask h3, #ask .why, #ask .opt, #queue li, #count')]
      .map(element => element.textContent)
    const parsed = new DOMParser().parseFromString(readFileSync(pagePath, 'utf8'), 'text/html')
    boot()
    expect(words(document)).toEqual(words(parsed))
    expect(document.querySelector('#demo noscript')).toBeNull()
  })

  it('answers three sample asks and starts again', () => {
    boot()
    expect(question()).toBe('Should the booking form ask for a phone number?')
    expect(document.querySelector('#count')?.textContent).toBe('3 waiting')
    for (const [label, next] of [
      ['No, email is enough', 'Send the lab report to Proofreader?'],
      ['Send it', 'Which photo goes on the garden page?'],
      ['Let my friend pick', 'Nothing else needs you.'],
    ] as const) {
      answer(label).click()
      expect(document.querySelector('#live')?.textContent).toContain(label)
      button('#next-ask').click()
      expect(question()).toBe(next)
    }
    expect(document.querySelector('#count')?.textContent).toBe('nothing')
    button('#again').click()
    expect(document.querySelector('#count')?.textContent).toBe('3 waiting')
    expect(question()).toBe('Should the booking form ask for a phone number?')
  })

  it('answers one ask per double-click and never moves on by itself', () => {
    boot()
    const first = answer('No, email is enough')
    first.click(); first.click()
    expect(document.querySelector('#count')?.textContent).toBe('2 waiting')
    const focused = document.activeElement
    vi.advanceTimersByTime(60_000)
    expect(question()).toBe('Should the booking form ask for a phone number?')
    expect(document.activeElement).toBe(focused)
  })

  it('ignores the rest of a double-click, whatever button is under it by then', () => {
    boot()
    const second = () => new MouseEvent('click', { bubbles: true, detail: 2 })
    answer('Yes, ask for both').click()
    button('#next-ask').dispatchEvent(second())
    expect(question()).toBe('Should the booking form ask for a phone number?')
    button('#next-ask').click()
    answer('Send it').dispatchEvent(second())
    expect(document.querySelector('#count')?.textContent).toBe('2 waiting')
  })

  it('takes a held Enter as one press', () => {
    boot()
    const press = (repeat: boolean) => {
      const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat })
      answer('No, email is enough').dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(press(false)).toBe(false)
    expect(press(true)).toBe(true)
  })

  it('moves focus only when the visitor presses something in the demo', () => {
    boot()
    expect(document.activeElement).toBe(document.body)
    answer('No, email is enough').click()
    expect(document.activeElement).toBe(button('#next-ask'))
    button('#next-ask').click()
    expect(document.activeElement).toBe(document.querySelector('#ask h3'))
    button('#under-switch').focus()
    button('#under-switch').click()
    expect(document.activeElement).toBe(button('#under-switch'))
  })

  it('shows what travels underneath, before and after each answer', () => {
    boot()
    const under = () => document.querySelector<HTMLElement>('#under')!
    expect(under().hidden).toBe(true)
    button('#under-switch').click()
    expect(button('#under-switch').getAttribute('aria-checked')).toBe('true')
    expect(under().textContent).toContain('"name": "flag"')
    answer('No, email is enough').click()
    expect(under().textContent).toContain('"name": "pending"')
    button('#next-ask').click()
    expect(under().hidden).toBe(false)
    expect(under().textContent).toContain('"method": "SendMessage"')
    answer('Send it').click()
    expect(under().textContent).toContain('TASK_STATE_COMPLETED')
    button('#next-ask').click()
    expect(under().textContent).toContain('neither MCP nor A2A')
    expect(under().querySelector('pre')).toBeNull()
  })

  it('opens underneath on the current ask, answered or not, and shows no request that was never made', () => {
    boot()
    const under = () => document.querySelector<HTMLElement>('#under')!
    answer('Yes, ask for both').click()
    button('#under-switch').click()
    expect(under().textContent).toContain('"reply": "Yes, ask for both"')
    expect(under().textContent).not.toContain('"name": "flag"')
    button('#under-switch').click()
    expect(under().hidden).toBe(true)
    button('#next-ask').click()
    expect(under().hidden).toBe(true)
    answer('Not yet').click()
    button('#under-switch').click()
    expect(under().textContent).toContain('no A2A request was made')
    expect(under().querySelector('pre, .wire')).toBeNull()
  })

  it('shows a session asking every time, because cards and guests cannot', () => {
    boot()
    for (const label of ['No, email is enough', 'Not yet', 'The tomatoes']) {
      expect(document.querySelector('#ask .ask-from b')?.textContent).toBe('Claude Code')
      answer(label).click()
      button('#next-ask').click()
    }
  })

  it('includes a palette-matched Three.js visual with a motion-safe fallback', () => {
    const { html } = boot()
    const canvas = document.querySelector<HTMLCanvasElement>('#agent-visual')
    expect(canvas).not.toBeNull()
    expect(canvas?.getAttribute('aria-hidden')).toBe('true')
    expect(heroScript().textContent).toContain(`await import('${THREE_MODULE}')`)
    expect(html).toContain("matchMedia('(prefers-reduced-motion: reduce)')")
    expect(html).toContain('var(--cp-accent)')
  })

  it('loads nothing from another site', () => {
    const { html } = boot()
    expect(document.querySelectorAll('script[type="importmap"], script[src], link')).toHaveLength(0)
    const source = heroScript().textContent ?? ''
    expect(source).not.toMatch(/^\s*import[\s{*]/m)
    expect([...source.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)].map(match => match[1])).toEqual([THREE_MODULE])
    // No script or style names another origin, not even protocol-relative.
    for (const block of document.querySelectorAll('script, style')) {
      expect(block.textContent).not.toMatch(/(?:[a-z][a-z\d+.-]*:)?\/\/[a-z\d-]+(?:\.[a-z\d-]+)+/i)
    }
    // Absolute URLs appear only in links and the SVG namespace...
    for (const element of document.querySelectorAll('*')) {
      for (const { name, value } of element.attributes) {
        if (/^\s*(?:[a-z][a-z\d+.-]*:)?\/\//i.test(value)) {
          expect(`${element.localName}[${name}]`, value).toMatch(/^(?:a\[href\]|svg\[xmlns\])$/)
        }
      }
    }
    // ...and every URL in the file, text included, names one of these hosts.
    const hosts = [...html.matchAll(/\b[a-z][a-z\d+.-]*:\/\/([^/\s"'<>`]+)/gi)].map(match => match[1])
    expect(hosts.filter(host => !['github.com', 'shariq.dev', 'www.w3.org'].includes(host!))).toEqual([])
  })

  it('vendors each module the hero loads, listed with its SHA-256 and npm source', () => {
    const { files, sources } = vendorManifest()
    const marketing = resolve('marketing')
    const entries = readdirSync(vendorDir, { recursive: true, withFileTypes: true })
    expect(entries.filter(entry => !entry.isFile() && !entry.isDirectory())).toEqual([])
    // The manifest lists exactly the files under marketing/vendor, in order, with their hashes.
    const vendored = entries
      .filter(entry => entry.isFile())
      .map(entry => relative(marketing, resolve(entry.parentPath, entry.name)).split('\\').join('/'))
      .filter(path => path !== 'vendor/manifest.json')
      .sort()
    expect(files.map(file => file.path)).toEqual(vendored)
    for (const { path, sha256 } of files) {
      expect(path).toMatch(/^vendor(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)+$/)
      expect(createHash('sha256').update(readFileSync(resolve(marketing, path))).digest('hex'), path).toBe(sha256)
      expect(sources.filter(({ directory }) => path.startsWith(`${directory}/`)), path).toHaveLength(1)
    }
    for (const source of sources) {
      // Each directory holds one npm release, named after it, with that release's license.
      const [, name, version] = source.package.match(/^([a-z\d][a-z\d._-]*)@(\d+\.\d+\.\d+)$/) ?? []
      expect(source.directory).toBe(`vendor/${name}-${version}`)
      expect(source.tarball).toBe(`https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`)
      expect(source.integrity).toMatch(/^sha512-[A-Za-z\d+/]{86}==$/)
      expect(source.license).toBe('MIT')
      expect(readFileSync(resolve(marketing, source.directory, 'LICENSE'), 'utf8')).toContain('The MIT License')
    }

    // Following imports from the hero reaches only listed files, and every listed module.
    const page = new URL('https://site.test/landing/')
    const loaded: string[] = []
    const queue = [new URL(THREE_MODULE, page)]
    for (let url = queue.shift(); url; url = queue.shift()) {
      const path = url.href.slice(page.href.length)
      expect(url.href.startsWith(page.href) && vendored.includes(path), `${url.href} is not vendored`).toBe(true)
      if (loaded.includes(path)) continue
      loaded.push(path)
      const module = readFileSync(resolve(marketing, path), 'utf8')
      expect(module, path).not.toMatch(/\bimport\s*\(/)
      for (const [, specifier] of module.matchAll(/^(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|^import\s*['"]([^'"]+)['"]/gm)) {
        queue.push(new URL(specifier!, url))
      }
    }
    expect(loaded.sort()).toEqual(vendored.filter(path => path.endsWith('.js')))
  })

  it('keeps the plain hero and a working demo when Three.js cannot load', async () => {
    boot()
    const canvas = document.querySelector<HTMLCanvasElement>('#agent-visual')
    expect(canvas?.hidden).toBe(false)
    const load = vi.fn((url: string) => Promise.reject(new TypeError(`Failed to fetch dynamically imported module: ${url}`)))

    await runHero(load)

    expect(load).toHaveBeenCalledWith(THREE_MODULE)
    expect(canvas?.hidden).toBe(true)
    answer('No, email is enough').click()
    expect(document.querySelector('#count')?.textContent).toBe('2 waiting')
  })

  it('resizes the hero renderer only when the canvas size changes', async () => {
    const hero = await startHero(false)
    expect(hero.three.sizes).toEqual([[640, 480]])
    vi.advanceTimersToNextFrame()
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(3)
    expect(hero.three.sizes).toEqual([[640, 480]])

    hero.size.width = 800
    vi.advanceTimersToNextFrame()
    expect(hero.three.sizes).toEqual([[640, 480], [800, 480]])
    expect(hero.three.draws()).toBe(4)

    // A resize seen between frames repaints at once instead of showing a cleared canvas.
    hero.size.width = 960
    hero.observeResize()
    expect(hero.three.sizes).toEqual([[640, 480], [800, 480], [960, 480]])
    expect(hero.three.draws()).toBe(5)
    vi.advanceTimersToNextFrame()
    expect(hero.three.sizes).toHaveLength(3)
    expect(hero.three.draws()).toBe(6)
  })

  it('pauses the hero animation offscreen and resumes exactly one loop', async () => {
    const hero = await startHero(false)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(2)

    hero.intersect(false)
    vi.advanceTimersToNextFrame()
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(2)

    hero.intersect(true)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(3)

    // Repeated reports, a batch that ends in view, and a motion-preference event leave
    // one loop: one draw per frame.
    hero.intersect(true)
    hero.intersect(false, true)
    hero.setReducedMotion(false)
    hero.intersect(true)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(4)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(5)

    // The newest entry decides, so a batch that ends offscreen stops the loop.
    hero.intersect(true, false)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(5)

    // Reduced motion stops a visible hero; allowing motion again resumes one loop.
    hero.intersect(true)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(6)
    hero.setReducedMotion(true)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(6)
    hero.setReducedMotion(false)
    hero.setReducedMotion(false)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(7)
  })

  it('resumes the hero where it stopped instead of spinning to catch up', async () => {
    const hero = await startHero(false)
    for (let frame = 0; frame < 30; frame += 1) vi.advanceTimersToNextFrame()
    // The core turns .14 rad per second animated, so one 60 Hz frame turns it at most this far.
    const oneFrame = .14 / 60
    const turned = () => {
      const [before, after] = hero.three.poses().slice(-2)
      return { core: Math.abs(after!.core - before!.core), cluster: Math.abs(after!.cluster - before!.cluster) }
    }
    expect(turned().core).toBeGreaterThan(0)

    // A minute offscreen: the first frame back moves no more than an ordinary frame.
    hero.intersect(false)
    vi.advanceTimersByTime(60_000)
    hero.intersect(true)
    vi.advanceTimersToNextFrame()
    expect(turned().core).toBeLessThanOrEqual(oneFrame)
    expect(turned().cluster).toBeLessThan(.01)

    // A hidden tab stops frames without an observer report; the next frame counts at most 50 ms.
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    vi.advanceTimersToNextFrame()
    frames.shift()!(1_000_000)
    frames.shift()!(1_060_000)
    expect(turned().core).toBeLessThanOrEqual(.14 * .05 + 1e-9)
  })

  it('redraws a reduced-motion hero after its canvas is resized', async () => {
    const hero = await startHero(true)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(1)

    // Scrolling the hero away and back neither draws nor animates it.
    hero.intersect(false)
    hero.intersect(true)
    vi.advanceTimersToNextFrame()
    expect(hero.three.draws()).toBe(1)

    hero.size.height = 360
    hero.observeResize()
    expect(hero.three.sizes).toEqual([[640, 480], [640, 360]])
    expect(hero.three.draws()).toBe(2)

    hero.observeResize()
    expect(hero.three.sizes).toHaveLength(2)
    expect(hero.three.draws()).toBe(2)
  })

  it('sends the answered ask’s dot to the middle', async () => {
    const hero = await startHero(false)
    const before = hero.three.dot('studio').position.x
    document.dispatchEvent(new CustomEvent('demo', { detail: { type: 'answer', id: 'studio' } }))
    for (let i = 0; i < 120; i += 1) vi.advanceTimersToNextFrame()
    expect(before).not.toBe(0)
    expect(Math.abs(hero.three.dot('studio').position.x)).toBeLessThan(0.05)
    expect(hero.three.dot('lab').position.x).not.toBe(0)

    // Starting the demo again brings every dot back.
    document.dispatchEvent(new CustomEvent('demo', { detail: { type: 'show', id: 'studio' } }))
    vi.advanceTimersToNextFrame()
    expect(hero.three.dot('studio').position.x).toBe(before)
    expect(hero.three.dot('studio').visible).toBe(true)
  })

  it('hides the dot at once with reduced motion', async () => {
    const hero = await startHero(true)
    document.dispatchEvent(new CustomEvent('demo', { detail: { type: 'answer', id: 'studio' } }))
    expect(hero.three.dot('studio').visible).toBe(false)
    expect(hero.three.dot('lab').visible).toBe(true)
    expect(hero.three.draws()).toBe(2)
  })

  it('follows the demo’s own buttons', async () => {
    const hero = await startHero(true)
    answer('No, email is enough').click()
    button('#next-ask').click()
    answer('Not yet').click()
    const shown = () => ['studio', 'lab', 'garden'].filter(id => hero.three.dot(id).visible)
    expect(shown()).toEqual(['garden'])
    button('#next-ask').click()
    answer('The tomatoes').click()
    button('#next-ask').click()
    expect(shown()).toEqual([])
    button('#again').click()
    expect(shown()).toEqual(['studio', 'lab', 'garden'])
  })

  it('respects an explicit dark preview and supports the appearance control', () => {
    boot({ query: '?scoutTheme=dark' })
    expect(document.documentElement.dataset.theme).toBe('dark')
    button('#theme-toggle').click()
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(button('#theme-toggle').getAttribute('aria-label')).toBe('Switch to dark')
    button('#theme-toggle').click()
    expect(button('#theme-toggle').getAttribute('aria-label')).toBe('Switch to light')
  })

  it('reuses the original app artwork at every branding location', () => {
    boot()
    const source = new DOMParser().parseFromString(
      readFileSync(resolve('assets/icon.svg'), 'utf8'), 'text/html',
    ).querySelector('svg')
    const mark = document.getElementById('mark')
    if (!source || !mark) throw new Error('Missing app artwork')
    function contents(root: Element): unknown[] {
      return [...root.children].map(element => ({
        name: element.localName,
        attributes: Object.fromEntries([...element.attributes].map(attribute => [attribute.name, attribute.value])),
        children: contents(element),
      }))
    }
    expect(mark.getAttribute('viewBox')).toBe(source.getAttribute('viewBox'))
    expect(contents(mark)).toEqual(contents(source))
    const brandIcons = document.querySelectorAll('.brand-mark use')
    expect(brandIcons.length).toBeGreaterThan(0)
    for (const icon of brandIcons) expect(icon.getAttribute('href')).toBe('#mark')
  })

  it('keeps small-screen reflow, focus, and reduced-motion rules in the standalone file', () => {
    const { html } = boot()
    expect(html).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^@]*animation: none !important; transition: none !important;/)
    expect(html).toContain(':focus-visible')
    expect(html).toContain('@media (max-width: 760px)')
    expect(html).toContain('minmax(0, 1fr)')
    expect(document.querySelectorAll('#questions details')).toHaveLength(4)
    for (const element of document.querySelectorAll('button')) {
      expect(element.getAttribute('aria-label') || element.textContent?.trim()).toBeTruthy()
    }
  })
})
