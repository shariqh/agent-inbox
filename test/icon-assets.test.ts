import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { release } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scratchDir } from './scratch.js'

const root = resolve(process.cwd())
const html = readFileSync(join(root, 'public', 'index.html'), 'utf8')
const css = readFileSync(join(root, 'public', 'style.css'), 'utf8')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts?: Record<string, string>
}

describe('the Agent Inbox identity assets', () => {
  it('wires generated browser icons and the pink in-page logo tile', () => {
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />')
    expect(html).toContain('<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png" />')
    expect(html).toContain('<link rel="icon" type="image/png" sizes="16x16" href="/favicon-16.png" />')
    expect(html).toContain('<span class="brand-mark" aria-hidden="true"><img class="brand-glyph" src="/icon-mark.svg" alt="" width="18" height="18" /></span>')
    expect(html).not.toContain('class="brand-mark" src=')
    expect(html).not.toContain('class="brand-dot"')
    // release 2 (R3): the rail's logo, 32 px with an 18 px mark
    expect(css).toMatch(/\.brand-mark\s*\{[^}]*width:\s*32px[^}]*height:\s*32px/s)
    expect(css).toMatch(/\.brand-mark\s*\{[^}]*border-radius: var\(--radius-small\);[^}]*background: var\(--app-logo-shine\), var\(--app-accent-mark\);[^}]*box-shadow: var\(--app-logo-shadow\);/s)
    expect(css).toMatch(/\.brand-glyph\s*\{[^}]*width: 18px;[^}]*height: 18px;/s)
    expect(html).not.toMatch(/cyan, yellow, and green/)
  })

  it('keeps the icon generator and package consumer explicit', () => {
    expect(pkg.scripts?.['generate:icons']).toBe('bash scripts/generate-icons.sh')
    const packageScript = readFileSync(join(root, 'scripts', 'package-app.sh'), 'utf8')
    expect(packageScript).toContain('npm run generate:icons -- --check')
    expect(packageScript).toContain('--icon="$ROOT/electron/icon.icns"')
    expect(packageScript.indexOf('generate:icons -- --check')).toBeLessThan(packageScript.indexOf('@electron/packager'))
    expect(() => readFileSync(join(root, 'scripts', 'render-icon.cjs'), 'utf8')).toThrow()
    const manifest = JSON.parse(readFileSync(join(root, 'assets', 'icon-manifest.json'), 'utf8')) as {
      sources?: unknown
      outputs?: unknown
    }
    expect(manifest.sources).toBeTruthy()
    expect(manifest.outputs).toBeTruthy()
  })

  it.runIf(process.platform === 'darwin')('has fresh deterministic generated outputs with standard ICNS representations', () => {
    execFileSync('bash', [join(root, 'scripts', 'generate-icons.sh'), '--check'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    const dimensions = (file: string): string => execFileSync(
      'sips',
      ['-g', 'pixelWidth', '-g', 'pixelHeight', file],
      { encoding: 'utf8' },
    ).match(/pixelWidth:\s*(\d+)[\s\S]*pixelHeight:\s*(\d+)/)?.slice(1).join('x') ?? ''

    expect(dimensions(join(root, 'assets', 'icon-1024.png'))).toBe('1024x1024')
    expect(dimensions(join(root, 'public', 'favicon-32.png'))).toBe('32x32')
    expect(dimensions(join(root, 'public', 'favicon-16.png'))).toBe('16x16')

    const iconset = join(scratchDir('agent-inbox-icon-'), 'AgentInbox.iconset')
    execFileSync('iconutil', ['--convert', 'iconset', '--output', iconset, join(root, 'electron', 'icon.icns')])
    for (const name of [
      'icon_16x16.png',
      'icon_16x16@2x.png',
      'icon_32x32.png',
      'icon_32x32@2x.png',
      'icon_128x128.png',
      'icon_128x128@2x.png',
      'icon_256x256.png',
      'icon_256x256@2x.png',
      'icon_512x512.png',
      'icon_512x512@2x.png',
    ]) {
      expect(() => readFileSync(join(iconset, name))).not.toThrow()
    }
  })
})

const read = (...parts: string[]): string => readFileSync(join(root, ...parts), 'utf8')
const sha256 = (...parts: string[]): string => createHash('sha256').update(readFileSync(join(root, ...parts))).digest('hex')
const attr = (text: string, name: string): string => text.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? ''
function present<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value')
  return value
}

/** The envelope's stroke, outer box and centre, measured from its drawn path (body rectangle first, then the flap). */
function envelopeOf(svg: string): { stroke: number, width: number, height: number, cx: number, cy: number, color: string, caps: string, joins: string } {
  const path = svg.match(/<path d="([^"]*)" fill="none" stroke="(#[0-9a-f]{6})" stroke-width="([\d.]+)" stroke-linecap="(\w+)" stroke-linejoin="(\w+)"/)
  if (!path) throw new Error('no stroked envelope path')
  const [, d = '', color = '', width = '', caps = '', joins = ''] = path
  const stroke = Number(width)
  const xs: number[] = []
  const ys: number[] = []
  for (const command of (d.split('Z')[0] ?? '').match(/[MHVA][^MHVA]*/g) ?? []) {
    const values = (command.slice(1).match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    if (command[0] === 'H') xs.push(present(values[0]))
    else if (command[0] === 'V') ys.push(present(values[0]))
    else if (command[0] === 'M') { xs.push(present(values[0])); ys.push(present(values[1])) }
    else { xs.push(present(values[5])); ys.push(present(values[6])) }
  }
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  return {
    stroke,
    width: right - left + stroke,
    height: bottom - top + stroke,
    cx: (left + right) / 2,
    cy: (top + bottom) / 2,
    color,
    caps,
    joins,
  }
}

describe('the envelope icon geometry', () => {
  const light = read('assets', 'icon.svg')
  const dark = read('assets', 'icon-dark.svg')

  it('is a plain envelope, no letters, centred at 72% of the tile with 7% round strokes', () => {
    for (const name of ['icon.svg', 'icon-dark.svg', 'icon-platform.svg', 'icon-mark.svg']) {
      const text = read('assets', name)
      expect(text, name).not.toMatch(/<text|monogram|filter="url\(#letterShadow\)"/)
    }
    const envelope = envelopeOf(light)
    expect(envelope.width / 1024).toBeCloseTo(0.72, 3)
    expect(envelope.stroke / 1024).toBeCloseTo(0.07, 3)
    expect(envelope.caps).toBe('round')
    expect(envelope.joins).toBe('round')
    expect(envelope.cx).toBeCloseTo(512, 1)
    expect(envelope.cy).toBeCloseTo(512, 1)
  })

  it('draws the web tile as a rounded square with 22.5% corners on the #c0477a to #8e2d55 field', () => {
    expect(light).toContain('<rect width="1024" height="1024" rx="230.4" fill="url(#field)"/>')
    expect(light).toContain('x1="0" y1="0" x2="1" y2="1"')
    expect(light).toContain('stop-color="#c0477a"')
    expect(light).toContain('stop-color="#8e2d55"')
    expect(envelopeOf(light).color).toBe('#ffffff')
  })

  it('has a dark tile #2A2A2A to #111111 with a #eb84bb envelope', () => {
    expect(dark).toContain('stop-color="#2a2a2a"')
    expect(dark).toContain('stop-color="#111111"')
    expect(envelopeOf(dark).color).toBe('#eb84bb')
    expect(envelopeOf(dark).stroke).toBe(envelopeOf(light).stroke)
  })

  it('uses 9% strokes at 16 and 32 px and keeps the envelope 72% wide', () => {
    const generated = scratchDir('agent-inbox-icon-draw-')
    execFileSync(process.execPath, [join(root, 'scripts', 'draw-icon.mjs'), generated])
    for (const name of ['web-small.svg', 'platform-small.svg']) {
      const small = readFileSync(join(generated, name), 'utf8')
      const envelope = envelopeOf(small)
      const tile = name === 'web-small.svg' ? 1024 : 824
      expect(envelope.stroke / tile, name).toBeCloseTo(0.09, 3)
      expect(envelope.width / tile, name).toBeCloseTo(0.72, 3)
    }
  })

  it('keeps the committed pictures equal to what scripts/draw-icon.mjs draws', () => {
    const generated = scratchDir('agent-inbox-icon-draw-')
    execFileSync(process.execPath, [join(root, 'scripts', 'draw-icon.mjs'), generated])
    const pairs: [string, string][] = [
      ['icon.svg', 'assets/icon.svg'],
      ['icon-dark.svg', 'assets/icon-dark.svg'],
      ['icon-mark.svg', 'assets/icon-mark.svg'],
      ['icon-platform.svg', 'assets/icon-platform.svg'],
      ['AppIcon.icon/icon.json', 'assets/AppIcon.icon/icon.json'],
    ]
    for (const [made, committed] of pairs) {
      expect(readFileSync(join(generated, made), 'utf8'), committed).toBe(read(committed))
    }
    expect(read('public', 'favicon.svg')).toBe(light)
    expect(read('public', 'icon-mark.svg')).toBe(read('assets', 'icon-mark.svg'))
  })

  it('puts the macOS tile on Apple\'s grid: an 824 px body with a 100 px margin in 1024', () => {
    const platform = read('assets', 'icon-platform.svg')
    expect(attr(platform, 'viewBox')).toBe('0 0 1024 1024')
    const outline = platform.match(/<path d="([^"]*)" fill="url\(#field\)"/)?.[1] ?? ''
    const numbers = (outline.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    expect(Math.min(...numbers)).toBe(100)
    expect(Math.max(...numbers)).toBe(924)
  })
})

describe('the macOS 26 layered icon', () => {
  const document = JSON.parse(read('assets', 'AppIcon.icon', 'icon.json')) as {
    'fill-specializations': { appearance?: string, value: { 'linear-gradient': string[], orientation: unknown } }[]
    groups: { layers: { 'image-name': string, 'hidden-specializations': { appearance?: string, value: boolean }[] }[], translucency: { enabled: boolean } }[]
    'supported-platforms': { squares: string[] }
  }
  const srgb = (hex: string): string => `extended-srgb:${[1, 3, 5].map(at => (parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(5)).join(',')},1.00000`

  it('takes the field from the document: the light and dark gradients, top left to bottom right', () => {
    const light = present(document['fill-specializations'][0])
    const dark = present(document['fill-specializations'][1])
    expect(light.appearance).toBeUndefined()
    expect(light.value['linear-gradient']).toEqual([srgb('#c0477a'), srgb('#8e2d55')])
    expect(dark.appearance).toBe('dark')
    expect(dark.value['linear-gradient']).toEqual([srgb('#2a2a2a'), srgb('#111111')])
    for (const { value } of [light, dark]) {
      expect(value.orientation).toEqual({ start: { x: 0, y: 0 }, stop: { x: 1, y: 1 } })
    }
  })

  it('keeps the envelope on its own layer, white in light and #eb84bb in dark, with no field in the layer', () => {
    const group = present(document.groups[0])
    expect(group.layers.map(layer => layer['image-name'])).toEqual(['envelope-light.png', 'envelope-dark.png'])
    expect(present(group.layers[0])['hidden-specializations']).toEqual([{ value: false }, { appearance: 'dark', value: true }])
    expect(present(group.layers[1])['hidden-specializations']).toEqual([{ value: true }, { appearance: 'dark', value: false }])
    expect(group.translucency.enabled).toBe(false)
    expect(document['supported-platforms']).toEqual({ squares: ['macOS'] })
    const png = (name: string): Buffer => readFileSync(join(root, 'assets', 'AppIcon.icon', 'Assets', name))
    for (const name of ['envelope-light.png', 'envelope-dark.png']) {
      const bytes = png(name)
      expect(bytes.readUInt32BE(16)).toBe(1024)
      expect(bytes.readUInt32BE(20)).toBe(1024)
      expect(bytes[25], 'RGBA, so the layer is transparent around the envelope').toBe(6)
    }
  })

  it('pins the compiled Assets.car to the document and layers it was compiled from', () => {
    const manifest = JSON.parse(read('assets', 'icon-manifest.json')) as { outputs: Record<string, string> }
    expect(manifest.outputs.assetsCar).toBe(sha256('electron', 'Assets.car'))
    const inputs = createHash('sha256').update(
      `${sha256('assets', 'AppIcon.icon', 'icon.json')}\n${sha256('assets', 'AppIcon.icon', 'Assets', 'envelope-light.png')}\n`
      + `${sha256('assets', 'AppIcon.icon', 'Assets', 'envelope-dark.png')}\n`,
    ).digest('hex')
    expect(manifest.outputs.assetsCarFrom).toBe(inputs)
  })

  // macOS 26 is Darwin 25; an older assetutil (the macOS 15 CI runners) lists no icon stacks in a layered icon's catalog
  const readsLayeredIcons = process.platform === 'darwin' && Number(release().split('.')[0]) >= 25
  it.runIf(readsLayeredIcons)('compiles to light, dark and tintable renditions named AppIcon', () => {
    const info = execFileSync('xcrun', ['assetutil', '--info', join(root, 'electron', 'Assets.car')], { encoding: 'utf8' })
    const entries = JSON.parse(info) as { AssetType?: string, Name?: string, Appearance?: string }[]
    const stacks = entries.filter(entry => entry.AssetType === 'IconImageStack' && entry.Name === 'AppIcon')
    expect(stacks.map(entry => entry.Appearance).sort()).toEqual(['ISAppearanceTintable', 'NSAppearanceNameAqua', 'NSAppearanceNameDarkAqua'])
  })

  it('ships through extraResource and CFBundleIconName while the .icns stays CFBundleIconFile', () => {
    const thin = read('scripts', 'build-thin-app.mjs')
    expect(thin).toContain("CFBundleIconFile: 'icon.icns'")
    expect(thin).toContain("CFBundleIconName: 'AppIcon'")
    expect(thin).toContain("extraResource: [join(repoRoot, 'electron', 'Assets.car')]")
    expect(thin).toContain("icon: join(repoRoot, 'electron', 'icon.icns'),")
    const packageScript = read('scripts', 'package-app.sh')
    expect(packageScript).toContain('--extra-resource="$ROOT/electron/Assets.car"')
    expect(packageScript).toContain('CFBundleIconName AppIcon')
    expect(read('scripts', 'macos-release-gates.mjs')).toContain("'Print :CFBundleIconName'")
  })
})
