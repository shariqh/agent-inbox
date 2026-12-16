export const GUIDE_ORDER: readonly string[]
export function checkGuidePage(id: string, markdown: string): string[]
export function guideLabels(markdown: string): string[]
export function labelDrawn(label: string, sources: string[]): boolean
export function buildGuideModule(dir: string): string
