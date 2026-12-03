export function isLoopback(address: string | undefined): boolean
export function openCard(card: Record<string, unknown>, url: string): Record<string, unknown>
export function startProxy(o: { target: string; token: string }): Promise<{ url: string; close(): Promise<void> }>
