export interface People {
  /** a hub's guest page (its /api/version carries `scope`) */
  guest: boolean
  /** this page's own person: null on the owner's page; the guest's person id, or undefined when unknown */
  self: string | null | undefined
  /** a guest's projects where its agents are on (public/attention.js's reader); empty otherwise */
  agents: string[]
  /** person id → display name; a guest's also holds the owner's under `owner` */
  names: Record<string, unknown>
}
type Person = string | null | undefined
interface Marked { project: string; person?: Person; reply_by?: Person; annotation_by?: Person; handled_by?: Person }
export function peopleOf(version: unknown): People
export function isMine(people: People, person: Person): boolean
export function whoLabel(people: People, person: Person): string
export function knowsName(people: People, person: Person): boolean
export function whoAgentHtml(people: People, person: Person, agent: string | null | undefined): string
export function ownStream(thing: { stream?: string | null; person?: Person } | null | undefined): string
export function sharedProjects(items: Marked[], boards: Array<Marked & { rows?: Array<Omit<Marked, 'project'>> }>): Set<string>
export function namesPeople(people: People, shared: Set<string>, project: string): boolean
export function othersApproval(people: People, ask: { action_owner?: string | null; status?: string; kind?: string; label?: string; person?: Person } | null | undefined): boolean
export function sharedWith(people: People, board: { person?: Person; rows?: Array<{ person?: Person }> }): string
export function answeredBy(people: People, by: Person, kind: string | null | undefined): string | null
