// Types for public/project-settings.js: Settings → Projects, each of This Mac's projects and its picture (release 7).

/** The most bytes a picked PNG may have: 64 KiB, as the route takes. */
export const PICK_MAX: number

/** A project's row from `/api/projects/icons/detail`. */
export interface ProjectIconDetail {
  project?: string
  from: 'picked' | 'letters' | 'found' | null
  found_file: string | null
  search_result: 'found' | 'none' | 'skipped' | 'too_large' | 'no_folder' | null
}

/** Where a project's picture comes from, or why it shows letters; no detail reads as no folder known yet. */
export function sourceLine(detail: ProjectIconDetail | null | undefined): string

/** What draws a picked file: `load` reads it as a picture, `canvas` makes a square of `size` px. */
export interface PictureDeps {
  load?: (file: Blob) => Promise<{ naturalWidth?: number; naturalHeight?: number; width?: number; height?: number }>
  canvas?: (size: number) => {
    getContext(kind: '2d'): { clearRect(x: number, y: number, w: number, h: number): void; drawImage(image: any, x: number, y: number, w: number, h: number): void } | null
    toBlob(done: (blob: Blob | null) => void, type: string): void
  }
}

/** The picture drawn centred into 128 px (96, then 64, while its PNG is over PICK_MAX), as base64 PNG; null for none. */
export function pictureToPng(file: Blob, deps?: PictureDeps): Promise<string | null>

export function renderProjectSettings(host: Element, opts: {
  /** This Mac's open projects, in rail order. */
  projects: () => string[]
  /** The `v` drawn for a project, or null for letters. */
  icon: (project: string) => string | null
  markOf: (project: string) => { slot: string; letter: string }
  /** A row's picture failed to load. */
  onFail: (project: string, v: string) => void
  /** A write landed. */
  onChange?: () => void
  fetchRef?: typeof fetch
  documentRef?: Document
  picture?: PictureDeps
}): { update(): void; refresh(): Promise<void> }
