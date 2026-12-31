// Types for public/project-pictures.js: a project's picture, drawn where its letters would be (release 7).

/** The UTF-8 bytes of `text` as base64url with no padding, as the picture route reads a name. */
export function base64url(text: string): string

/** Where a project's picture of revision `v` is read: `/api/projects/icon?p=<base64url>&v=<v>`. */
export function iconSrc(project: string, v: string): string

export interface ProjectIcons {
  /** The list a read gave, `{ project: v }`; anything else reads as no pictures. */
  set(next: unknown): void
  list(): Readonly<Record<string, string>>
  /** The `v` drawn for `project`, or null when it draws letters (none listed, or that `v` failed to load). */
  revision(project: string | null | undefined): string | null
  fail(project: string, v: string): void
}

export function createProjectIcons(): ProjectIcons

/**
 * Draws the picture in `el` as `className project-tile` with one `img alt=""`; an element already drawing it is left
 * alone. `data-icon="drawn"` marks a picture that loaded with a width; `onFail` runs for one that did not.
 */
export function paintPicture(el: HTMLElement, className: string, project: string, v: string, opts: { onFail: () => void; documentRef?: Document }): void
