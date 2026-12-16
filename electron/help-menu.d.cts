export type HelpTarget = 'guide' | 'keyboard' | 'told' | 'logs'

export interface MenuTemplateItem {
  id?: string
  label?: string
  role?: string
  type?: string
  click?(): void
  [key: string]: unknown
}

export const HELP_ITEMS: ReadonlyArray<[HelpTarget, string]>
export function helpMenuTemplate(open: (what: HelpTarget) => void): {
  role: 'help'
  label: 'Help'
  submenu: Array<MenuTemplateItem & { id: string; label: string; click(): void }>
}
export function viewMenuTemplate(options: {
  developer: boolean
  hubItems: object[]
  zoomItems: object[] | null
}): { label: 'View'; submenu: MenuTemplateItem[] }
