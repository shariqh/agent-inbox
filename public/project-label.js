// The project names a person reads. A connector's questions (docs/relay.md) are all filed under the
// reserved key `@relay`, which the page shows as "Duet"; one that names its own project reads
// "<label> · Duet". Only what is read changes: grouping, filters, colours and data attributes keep
// the key. Pure: no imports, no DOM.
const RELAY_KEY = '@relay'
const RELAY_NAME = 'Duet'

/** @param {string} project */
export function isConnectorProject(project) {
  return project === RELAY_KEY
}

/** A bare project name as a person reads it. */
export function displayProject(project) {
  return project === RELAY_KEY ? RELAY_NAME : project
}

/** One item's project as a person reads it: a connector question's label goes first. */
export function itemProjectLabel(item) {
  const label = item?.project === RELAY_KEY ? item.relay_project : null
  return label ? `${label} · ${RELAY_NAME}` : displayProject(item?.project)
}
