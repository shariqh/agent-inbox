// Types for public/hub-shared-fetch.js (Settings slice 2): the fetch the hub's Google Drive block of This Mac's Settings uses.

/** The members of agentInboxConnect this module needs (electron/setup-preload.cjs). */
export interface HubSharedBridge {
  hubShared?(id: string, action: 'status' | 'connect' | 'finish' | 'disconnect' | 'projects', body?: unknown): Promise<unknown>
}

/**
 * A fetch for the five shared-location routes of the hub `id`; any other route or method rejects. The answer is
 * `{ ok, json() }`: ok when the hub (through main) did not refuse, with a refusal's `{ ok: false, reason }` as the body.
 */
export function hubSharedFetch(
  id: string,
  opts?: { connect?: () => HubSharedBridge | null | undefined },
): (url: string, init?: RequestInit) => Promise<Response>
