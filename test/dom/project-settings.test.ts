// @vitest-environment jsdom
// test/dom/project-settings.test.ts: Settings → Projects on a bare host (public/project-settings.js, release 7). A
// chosen picture is drawn into a square canvas, at most 64 KiB as PNG, and sent to This Mac; each row's words say where
// its picture comes from. The booted page is in project-pictures.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PICK_MAX, pictureToPng, renderProjectSettings, sourceLine } from '../../public/project-settings.js'
import { settle, useDomTest } from './harness.js'

useDomTest()

afterEach(() => {
  document.body.replaceChildren()
})

/** A stand-in canvas whose PNG is `bytesAt(size)` long, recording what was drawn where. */
function canvases(bytesAt: (size: number) => number) {
  const made: Array<{ size: number; drawn: number[][] }> = []
  const canvas = (size: number) => {
    const record = { size, drawn: [] as number[][] }
    made.push(record)
    return {
      width: size,
      height: size,
      getContext: () => ({
        clearRect: () => {},
        drawImage: (_image: unknown, x: number, y: number, w: number, h: number) => { record.drawn.push([x, y, w, h]) },
      }),
      toBlob: (done: (blob: Blob | null) => void, type: string) => done(new Blob([new Uint8Array(bytesAt(size)).fill(7)], { type })),
    }
  }
  return { made, canvas }
}

describe('pictureToPng', () => {
  it('draws the picture centred in a 128 px square and gives its PNG as base64', async () => {
    const { made, canvas } = canvases(() => 3000)
    const png = await pictureToPng(new Blob(['x']), { load: async () => ({ naturalWidth: 300, naturalHeight: 150 }), canvas })
    expect(made.map((m) => m.size)).toEqual([128])
    expect(made[0]!.drawn).toEqual([[0, 32, 128, 64]])
    expect(Buffer.from(png!, 'base64')).toHaveLength(3000)
  })

  it('tries a smaller square while the PNG would be over 64 KiB, so what it sends is at most 64 KiB', async () => {
    const { made, canvas } = canvases((size) => (size > 64 ? PICK_MAX + 1 : PICK_MAX))
    const png = await pictureToPng(new Blob(['x']), { load: async () => ({ naturalWidth: 40, naturalHeight: 40 }), canvas })
    expect(made.map((m) => m.size)).toEqual([128, 96, 64])
    expect(Buffer.from(png!, 'base64').length).toBeLessThanOrEqual(64 * 1024)
    expect(PICK_MAX).toBe(64 * 1024)
  })

  it('gives null for a picture it cannot read or that has no size', async () => {
    const { canvas } = canvases(() => 10)
    expect(await pictureToPng(new Blob(['x']), { load: async () => { throw new Error('not a picture') }, canvas })).toBeNull()
    expect(await pictureToPng(new Blob(['x']), { load: async () => ({ naturalWidth: 0, naturalHeight: 0 }), canvas })).toBeNull()
  })
})

describe('sourceLine', () => {
  it('says where each project\'s picture comes from, or why it shows letters', () => {
    expect(sourceLine({ from: 'picked', found_file: null, search_result: null })).toBe('Your picture')
    expect(sourceLine({ from: 'found', found_file: 'assets/icon.svg', search_result: 'found' })).toBe('Found in assets/icon.svg')
    expect(sourceLine({ from: 'letters', found_file: 'assets/icon.svg', search_result: 'found' })).toBe('Letters')
    expect(sourceLine({ from: null, found_file: null, search_result: 'none' })).toBe('Letters: no picture in its folder')
    expect(sourceLine({ from: null, found_file: null, search_result: 'too_large' })).toBe('Letters: the picture in its folder is over 64 KB')
    expect(sourceLine({ from: null, found_file: null, search_result: 'skipped' })).toBe('Letters: its folder is in Documents or another place it skips')
    expect(sourceLine({ from: null, found_file: null, search_result: 'no_folder' })).toBe('Letters: no folder known yet')
    expect(sourceLine(undefined)).toBe('Letters: no folder known yet')
  })
})

describe('a row\'s picture', () => {
  function draw(fetchRef: typeof fetch, picture?: Parameters<typeof renderProjectSettings>[1]['picture']) {
    const host = document.body.appendChild(document.createElement('div'))
    const changed = vi.fn()
    const group = renderProjectSettings(host, {
      projects: () => ['garden'],
      icon: () => null,
      markOf: () => ({ slot: '2', letter: 'g' }),
      onFail: () => {},
      onChange: changed,
      fetchRef,
      documentRef: document,
      ...(picture ? { picture } : {}),
    })
    return { host, group, changed }
  }

  it('sends a chosen file to This Mac as a PNG, then reads the rows again', async () => {
    const posts: Array<{ url: string; body: unknown }> = []
    let picked = false
    const fetchRef = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) })
        picked = true
        return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify(picked ? [{ project: 'garden', from: 'picked', found_file: null, search_result: null }] : []), { headers: { 'content-type': 'application/json' } })
    }) as unknown as typeof fetch
    const { canvas } = canvases(() => 5)
    const { host, group, changed } = draw(fetchRef, { load: async () => ({ naturalWidth: 64, naturalHeight: 64 }), canvas })
    await group.refresh()
    expect(host.querySelector('.project-source')!.textContent).toBe('Letters: no folder known yet')
    const input = host.querySelector<HTMLInputElement>('.project-row input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'logo.png', { type: 'image/png' })], configurable: true })
    input.dispatchEvent(new window.Event('change'))
    await vi.waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ url: '/api/projects/icon', body: { project: 'garden', png: Buffer.from(new Uint8Array(5).fill(7)).toString('base64') } })
    await vi.waitFor(() => expect(host.querySelector('.project-source')!.textContent).toBe('Your picture'))
    expect(changed).toHaveBeenCalled()
  })

  it('says so on the row when the picture cannot be read, or This Mac refuses it', async () => {
    const fetchRef = vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST'
      ? new Response(JSON.stringify({ ok: false, error: 'a project and a PNG of 32 to 256 px, at most 64 KiB' }), { status: 400 })
      : new Response('[]', { headers: { 'content-type': 'application/json' } }))) as unknown as typeof fetch
    const { canvas } = canvases(() => 5)
    let readable = false
    const { host, group } = draw(fetchRef, { load: async () => { if (!readable) throw new Error('no'); return { naturalWidth: 64, naturalHeight: 64 } }, canvas })
    await group.refresh()
    const input = host.querySelector<HTMLInputElement>('.project-row input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'notes.txt')], configurable: true })
    input.dispatchEvent(new window.Event('change'))
    const message = () => host.querySelector<HTMLElement>('.project-row .project-message')
    await vi.waitFor(() => expect(message()?.textContent).toBe('That picture couldn’t be read. Choose a PNG, JPEG, SVG or ICO file.'))
    expect(message()!.getAttribute('role')).toBe('status')
    readable = true
    input.dispatchEvent(new window.Event('change'))
    await vi.waitFor(() => expect(message()?.textContent).toBe('Agent Inbox couldn’t save that. Try again.'))
    await settle()
  })
})
