// Types for public/guide-pages.js, generated from docs/guide by scripts/guide-pages.mjs.

export interface GuidePage {
  id: string
  title: string
  summary: string
  markdown: string
  /** The page's task headings (its `## ` lines), in order, without the closing two. */
  headings: string[]
}

export const GUIDE_PAGES: readonly GuidePage[]
