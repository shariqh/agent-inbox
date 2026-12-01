// The shared location's copies of the files cards name, as the page draws them: one more small action,
// "Open the shared copy", on a file chip or inline file link whose copy has a link (public/source.js).
//
// app.js reads GET /api/shared-location/files with each poll and hands its body to `set`; a failed read
// (a 404 from an older viewer, a network error) is no data. A link is keyed by the item or plan row whose
// text names the file and the path as that text names it, joined to its folder when repo-relative, which
// is how the hub records it (src/shared-rule.ts). The URL is drawn only through source.js's anchorHtml.
import { hubFileEntity } from '/hub-files.js'
import { repoFilePath } from '/source.js'

export function installSharedFiles() {
  let links = new Map()
  let held = null
  return {
    /** The last files body, or null. */
    set(body) {
      if (body === held) return
      held = body
      links = new Map()
      for (const file of body?.files ?? []) {
        if (typeof file?.link === 'string') links.set(`${file.kind} ${file.id} ${file.path}`, file.link)
      }
    },
    /** The link of the copy of `link`'s file, named in `entity`'s text, or null. */
    linkFor(entity, link) {
      const owner = hubFileEntity(entity)
      if (owner === null || typeof link?.path !== 'string') return null
      const path = typeof link.root === 'string' && link.root !== '' ? repoFilePath(link.root, link.path) : link.path
      return links.get(`${owner.kind} ${owner.id} ${path}`) ?? null
    },
  }
}
