// test/shell.test.ts
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8')
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8')
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
const sourceFn = (name: string, endMarker: string): string => {
  const start = js.indexOf(name)
  expect(start, `${name} not found in public/app.js`).toBeGreaterThan(-1)
  const end = js.indexOf(endMarker, start)
  expect(end, `end marker ${endMarker} not found after ${name}`).toBeGreaterThan(-1)
  return js.slice(start, end)
}

describe('shell markup', () => {
  it('drops the section stack and the outline sidebar', () => {
    expect(html).not.toContain('id="sidebar"')
    expect(html).not.toContain('class="section"')
    expect(html).not.toContain('data-sub=')
  })

  it('keeps the heading in the top bar and assigns filters to their responsive shell surfaces', () => {
    expect(html).toContain('id="topbar"')
    expect(html).toContain('class="brand-mark"')
    expect(html).toContain('id="status"')
    expect(html).toContain('id="pauseHint"')
    expect(html).toContain('id="agentSelect"')
    expect(html).toContain('id="search"')
    expect(html).toContain('id="gear"')
    const sidebar = html.slice(html.indexOf('<aside id="sideRail" class="sidebar-shell"'), html.indexOf('</aside>'))
    const topbar = html.slice(html.indexOf('<header id="topbar">'), html.indexOf('</header>'))
    // release 2 (T7): the agent menu sits beside the title, in the bar's title group
    const title = topbar.slice(topbar.indexOf('<div class="top-title">'), topbar.indexOf('<div class="floating-search"'))
    expect(sidebar).not.toContain('id="agentSelect"')
    expect(title).toMatch(/<label class="agent-pick">\s*<select id="agentSelect"/)
    expect(topbar).toContain('id="search"')
    // release 4: the top bar's search is a button that opens the launcher
    expect(html).toMatch(/<div class="floating-search">\s*<button id="search"[^>]*aria-haspopup="dialog"[^>]*aria-keyshortcuts="Meta\+K Control\+K"/)
  })

  it('dims the app chrome behind Settings without motion', () => {
    expect(js).toContain("document.body.classList.toggle('settings-open', id === 'setup')")
    expect(css).toContain('body.settings-open #rail')
    // release 4 (L7): the top bar's button leaves the dim, since Command-K opens the launcher over Settings
    expect(css).not.toContain('body.settings-open .floating-search')
    expect(css).not.toMatch(/settings-open[^}]*transition/)
  })

  it('has a project rail and the three content tabs in product order, then the Agent cards tab (Live is a footer strip, not a tab)', () => {
    expect(html).toContain('id="rail"')
    const tabs = [...html.matchAll(/<button class="tab"[^>]*data-tab="(\w+)"/g)].map((m) => m[1])
    // UX pass, slice 4: Find in place of Notes and History, and (step B) of Chats
    expect(tabs).toEqual(['dashboard', 'boards', 'agents', 'find', 'cards'])
    expect(html).not.toContain('data-tab="live"')
    // Agent cards step 1 (D1): hidden until the mesh is on, with no count, and CSS that lets it hide
    const cards = /<button class="tab"[^>]*data-tab="cards"[^>]*>[\s\S]*?<\/button>/.exec(html)?.[0] ?? ''
    expect(cards).toMatch(/data-tab="cards"[^>]* hidden>/)
    expect(cards).not.toContain('tab-count')
    expect(cards).toContain('<span class="tab-name">Agent cards</span>')
    // the rail items' own [hidden] rule, which beats .tab's display, open rail or closed
    expect(css).toContain(':is(.tab, .rail-tab, .closed-projects-trigger, .gear, .rail-names)[hidden], #keyboardHelp[hidden] { display: none; }')
    // the agent's page folds into the tab's panel (D3): no panel or tab of its own
    expect(html).toMatch(/<section class="panel" id="cards" role="tabpanel"[^>]* hidden>/)
    expect(html).toMatch(/<div id="agentPage" class="agent-cards-agent" hidden><\/div>/)
    expect(html).not.toContain('data-tab="agent"')
  })

  it('gives every counted tab a count slot', () => {
    for (const t of ['dashboard', 'boards', 'find']) {
      expect(html, t).toMatch(new RegExp(`data-tab="${t}"[\\s\\S]*?<span class="tab-name">[^<]+</span><span class="tab-count"`))
    }
  })

  it('keeps every render host the viewer writes into', () => {
    for (const host of [
      'id="dashboard"', 'id="needsYou"', 'id="boards"', 'id="find"', 'id="setup"',
      'id="needsYouList"', 'class="rows"', 'id="findQuery"', 'id="findList"', 'id="findStatus"', 'id="findFoot"',
      // step B: the Chats line under the chips and the chats' failure line at the list's foot
      'id="findChats"', 'id="findChatsFoot"',
      'class="boards"', 'class="setup-body"',
    ]) expect(html, host).toContain(host)
  })

  it('has the strip in the bottom slot (T1, F11)', () => {
    expect(html).not.toMatch(/id="live(Bar|Strip|Drawer|Pin)"/)
    expect(html).toMatch(/<button id="sessionsIndicator"[^>]*type="button"/)
    expect(html).toContain('<span class="si-k"></span><span class="si-v">Checking sessions…</span>')
    // inside the slot, the workspace's last child, past the rail and its gear
    const slot = html.slice(html.indexOf('<footer id="agentSlot"'), html.indexOf('</footer>'))
    expect(slot).toMatch(/<button id="sessionsIndicator"/)
    expect(slot).toContain('aria-label="Agents at work"')
    for (const cls of ['strip-items', 'strip-more', 'strip-rest', 'strip-quiet', 'si-older', 'strip-offline', 'strip-measure']) expect(slot).toContain(`class="${cls}"`)
    expect(html.indexOf('id="gear"')).toBeLessThan(html.indexOf('id="sessionsIndicator"'))
  })

  it('places Agents between Plans and Find, with its page after Plans (release 5, A1, A2)', () => {
    expect(html.indexOf('data-tab="boards"')).toBeLessThan(html.indexOf('data-tab="agents"'))
    expect(html.indexOf('data-tab="agents"')).toBeLessThan(html.indexOf('data-tab="find"'))
    expect(html).toMatch(/data-tab="agents" aria-selected="false" data-tip="Agents" data-keys="G L"/)
    expect(html.indexOf('id="boards"')).toBeLessThan(html.indexOf('<section class="panel" id="agents" role="tabpanel"'))
    const page = html.slice(html.indexOf('id="agents"'), html.indexOf('</section>', html.indexOf('class="lanes-slot" data-tab="agents"')))
    const order = ['id="agentsTitle"', 'id="agentsLead"', 'id="agentsRange"', 'id="agentsTimeline"', 'id="agentsStats"', 'id="agentsUsage"', 'class="lanes-slot" data-tab="agents"']
    expect(order.map((s) => page.indexOf(s))).toEqual([...order.map((s) => page.indexOf(s))].sort((a, b) => a - b))
    expect(page).toMatch(/role="radiogroup" aria-label="Period"/)
    expect([...page.matchAll(/data-range="(\w+)"/g)].map((m) => m[1])).toEqual(['24h', '7d', '30d'])
  })

  it('leaves the pieces later tasks build in JS out of the static markup', () => {
    // Task 9 owns the pause hint's text, Task 13 the boards header and the
    // archived fold, Task 18 the responsive layer — none of them reopen this file
    expect(html).not.toContain('id="now"')
    expect(html).not.toContain('id="rowTabs"')
    expect(html).not.toContain('panel-tools')
    expect(html).not.toContain('id="archived"')
    expect(html).not.toContain('archived-fold')
  })
})

describe('shell css', () => {
  it('drops the sidebar, section, now-strip and pill-strip rules', () => {
    expect(css).not.toContain('#sidebar')
    expect(css).not.toContain('#filters')
    expect(css).not.toContain('.section')
    expect(css).not.toContain('#now')
    expect(css).not.toContain('.now-head')
  })

  it('drops the kind-based left stripe', () => {
    expect(css).not.toContain('.item.question')
    expect(css).not.toContain('.item.note')
    expect(css).not.toContain('.item.answered')
    expect(css).not.toContain('border-left-width')
  })

  it('keeps the search box and adds the rail + tabstrip', () => {
    expect(css).toContain('.search-box')
    expect(css).toContain('#rail')
    expect(css).toContain('.tabstrip')
    expect(css).toContain('.panel[hidden]')
  })

  // Task 18 owns every @media rule in this file, appended last so it wins the
  // cascade over the shell (Task 6), boards chrome (Task 13) and focus rules
  // (Task 17) above it. Nothing enforced that beyond a manual grep until fix
  // round 1 — pin it so a future task can't slip a responsive rule in earlier
  // (matching `@media (`, not just the string "@media", so this doesn't trip
  // on the block's own explanatory comment mentioning "@media block").
  // #302 added the one other @media rule, the reduced-motion block, which is
  // not responsive and sits before this one (test/motion-css.test.ts pins it).
  // The look's forced-colours block (the Settings switch, test/look-ink.test.ts pins it) is not
  // responsive either, and sits before it too, with the one block that draws the search fields'
  // clear cross while forced colours are off.
  it('has exactly one responsive @media rule, appended at EOF', () => {
    const mediaRules = css.match(/@media\s*\([^)]*\)\s*\{/g) ?? []
    expect(mediaRules.filter((rule) => !/prefers-reduced-motion|forced-colors/.test(rule))).toEqual(['@media (max-width: 1279px) {'])
    expect(mediaRules.filter((rule) => /prefers-reduced-motion/.test(rule)).length).toBe(1)
    expect(mediaRules.filter((rule) => /forced-colors/.test(rule))).toEqual(['@media (forced-colors: none) {', '@media (forced-colors: active) {'])
    expect(css.search(/@media\s*\(forced-colors/)).toBeLessThan(css.indexOf('@media (max-width: 1279px)'))
    const idx = css.indexOf('@media (max-width: 1279px)')
    expect(css.search(/@media\s*\(prefers-reduced-motion/)).toBeLessThan(idx)
    expect(idx).toBeGreaterThan(-1)
    const tail = css.slice(idx)
    const lastClose = tail.lastIndexOf('}')
    expect(tail.slice(lastClose + 1).trim(), "content found after the @media block's closing brace").toBe('')
  })
})

describe('shell script', () => {
  it('deletes every sidebar-era render path, so nothing calls a symbol that is gone', () => {
    for (const dead of ['renderSub', 'renderPills', 'renderNow', 'initSections', 'COLLAPSE_KEY', 'renderArchived']) {
      expect(js, `${dead} survives`).not.toContain(dead)
    }
  })

  it('wires the new shell entry points', () => {
    expect(js).toContain('function renderAgentSelect')
    expect(js).toContain('function showPanel')
    expect(js).toContain('initAgentSelect()')
    expect(js).toContain('initGear()')
  })
})

// The strip in the bottom slot (#454, release 5) is a single-glance ambient
// summary, not a triage surface, so rail/agent filtering and search must never
// scope it (§7's filter-blindness invariant, generalized), or "0 working" becomes
// a lie the moment the human filters to a project nothing is running in. Agents,
// a page you deliberately read, follows the lens like every other tab.
// This pins the SOURCE TEXT, what the strip reads, because that is the actual
// invariant; the behavioural half runs in test/dom.
describe('the strip is global, never rail-scoped (A8, T2)', () => {
  it('paints the strip from globalCards, never the lens', () => {
    const body = sourceFn('function renderAgentStrip()', '\nfunction ')
    expect(body).toMatch(/globalCards/)
    expect(body).not.toMatch(/visibleData|liveInLens|projectFilter|agentFilter/)
    // and globalCards itself is built with no lens: the closed list it reads is not narrowed by a peek
    const built = sourceFn('const everyAsk = buildRelay(', 'globalOutcomes = everyAsk.outcomes')
    expect(built).toMatch(/globalCards = /)
    expect(built).not.toMatch(/visibleData|liveInLens|projectFilter|agentFilter|dashboardClosedProjects/)
  })

  it('reads the Agents home under the rail lens', () => {
    const line = js.split('\n').find((l) => l.includes('agentsHome.paint({'))
    expect(line, 'no agentsHome.paint( call found in app.js').toBeTruthy()
    expect(js).toMatch(/activity: liveInLens\(\)/)
  })
})

// load()'s fetch + renderIfIdle() are wrapped in try/catch; a bare `catch {}`
// swallows every exception — including one thrown inside render() itself — and
// silently leaves the page blank with no console signal. That is exactly the
// failure mode that made the "none of the buttons work" incident (0 needs-you
// items, empty panel) hard to diagnose. This pins that the catch binds the
// error and logs it, so nobody can silently reintroduce the bare catch. The
// 'disconnected' status behaviour for a genuine fetch failure must survive.
describe("load()'s catch logs instead of swallowing (incident: silent blank page)", () => {
  it('binds the caught error and passes it to console.error', () => {
    const m = js.match(/async function load\(\)[\s\S]*?\n\}/)
    expect(m, 'load() not found').toBeTruthy()
    const body = m![0]
    expect(body).toMatch(/catch\s*\(\s*\w+\s*\)\s*\{/)
    const caught = body.match(/catch\s*\(\s*(\w+)\s*\)\s*\{([\s\S]*?)\n\s*\}\s*$/)
    expect(caught, 'no catch(err) { … } block found in load()').toBeTruthy()
    const [, errName, catchBody] = caught!
    expect(catchBody).toMatch(new RegExp(`console\\.error\\(\\s*${errName}\\s*\\)`))
    expect(catchBody).toContain("'disconnected'")
  })
})

// ── issue #32: close / reopen a project ──────────────────────────────────────
// SOURCE-TEXT pins for the properties no runtime assertion can see: WHICH data
// each call site is handed. The behavioural half — clicking ×, peeking, the
// banner, the implicit reopen — runs for real against jsdom in
// test/dom/closed-projects.test.ts. Keep both; they cover different things.
//
// The body-slicing helper is the established idiom from
// test/critical-fixes.test.ts. Do NOT write `attentionCount\([^)]*lastData\.closed`:
// `[^)]*` cannot cross the `)` that closes `allItems(lastData.g)`, so it can
// never match correct code.
describe('closed projects (issue #32)', () => {
  const fn = (name: string, endMarker: string) => {
    const start = js.indexOf(name)
    expect(start, `${name} not found in public/app.js`).toBeGreaterThan(-1)
    const end = js.indexOf(endMarker, start)
    expect(end, `end marker ${endMarker} not found after ${name}`).toBeGreaterThan(-1)
    return js.slice(start, end)
  }

  it('applyBadge computes the title count with the closed set', () => {
    expect(fn('function applyBadge()', '\n// The rendered Needs-you row'))
      .toMatch(/attentionCount\([\s\S]*?lastData\.closed/)
  })

  it("the Needs-you tab count reads it too, on one line so tabs.test.ts's line pin still holds", () => {
    const line = js.split('\n').find((l) => l.includes('globalAttention:'))
    expect(line, line).toMatch(/lastData\.closed/)
  })

  it('load() fetches the closed set defensively — a missing route must not blank the page', () => {
    const body = fn('async function load()', '\n// fix round 1 (hardening)')
    expect(body).toContain('/api/projects/closed')
    // an older viewer answers 404 with HTML; a bare .json() would throw into
    // load()'s catch and turn the whole page 'disconnected'
    // (the read carries the stall limit's signal, slow links step 1)
    // #787: through pageFetch, which reads /api/all/projects/closed while All is chosen
    expect(body).toMatch(/pageFetch\('\/api\/projects\/closed', signal\)[\s\S]*?r\.ok[\s\S]*?\.catch\(/)
    expect(body).toMatch(/lastData = \{[^}]*closed/)
  })

  it('the ambient frame reconciles the rail before applying the closed-project lens', () => {
    const body = fn('function paintAmbient()', '\nfunction paintEditableSurfaces(')
    // renderRail is what reconciles a stale projectFilter, and withoutClosed
    // reads projectFilter to decide whether this is a peek
    expect(body.indexOf('renderRail()')).toBeLessThan(body.indexOf('withoutClosed(lastData)'))
  })

  it('the strip stays global; pink there is asking only (T11)', () => {
    const body = fn('function paintAmbient()', '\nfunction paintEditableSurfaces(')
    expect(body).toMatch(/renderAgentStrip\(\)/)
    expect(sourceFn('function renderAgentStrip()', '\nfunction ')).not.toMatch(/accent|pink/)
    // the sessions the lens shows are filtered by project/agent only, never by closure
    const lens = fn('function liveInLens()', '\n}')
    expect(lens, 'the Agents home must not be closure-scoped').not.toMatch(/closed/i)
  })

  it('renderRail splits open from closed and builds the Archived popover from the pure rail helpers', () => {
    const body = fn('function renderRail()', '\n// the top bar')
    for (const call of ['splitClosed(', 'closedRailEntries(', 'suppressedTotal(', 'closedProjectsControl(']) {
      expect(body, call).toContain(call)
    }
    expect(js).toContain('rail-close')
    // R10, R14: the fold, its label and the reopen arrow on a rail row are gone
    expect(js).not.toMatch(/closedFoldLabel|closed-fold|rail-reopen|function closedFoldEl\(/)
  })

  it('the rail signature includes the closed rows, or the rail goes stale', () => {
    const body = fn('function renderRail()', '\n// the top bar')
    const sig = body.split('\n').find((l) => l.includes('const sig = JSON.stringify(['))!
    expect(sig).toContain('closedEntries')
    // release 4: no popover, so no fold state
    expect(sig).not.toContain('foldOpen')
  })

  it('draws no marks before the version is read, and draws them once it is (R13)', () => {
    const body = fn('function renderRail()', '\n// the top bar')
    expect(body.indexOf('if (!versionSettled)')).toBeGreaterThan(-1)
    expect(body.indexOf('if (!versionSettled)')).toBeLessThan(body.indexOf('const sig = JSON.stringify(['))
    const version = fn('function refreshLiveVersion()', '\n// ── shared project')
    expect(version).toMatch(/versionSettled = true[\s\S]*if \(lastData\) renderRail\(\)/)
  })

  it('keeps one rail at every width: no phone, tablet or compact-masthead project modes (R17)', () => {
    for (const name of ['tabletProjectsMode', 'projectNavigationMode', 'compactMastheadWidth', 'setProjectDisclosure',
      'updateProjectDisclosure', 'PROJECT_DISCLOSURE_MAX', 'tabletForcedOpenKey', 'tabletDismissedOpenKey',
      'tabletClosedSnapshot', 'forcedOpenKey', 'initProjectDisclosure']) {
      expect(js, name).not.toContain(name)
    }
  })

  it('the Archived trigger opens the launcher\'s Archived projects group; the popover is gone (release 4)', () => {
    expect(js).not.toMatch(/function initArchivedPopover\(|function setClosedProjectsOpen\(|closedProjectsPopover/)
    const trigger = fn('function closedProjectsControl(', '\n// The peek banner')
    expect(trigger).toContain("openLauncher({ group: 'archived' })")
    expect(trigger).toContain("setAttribute('aria-haspopup', 'dialog')")
    expect(trigger).not.toContain('aria-expanded')
  })

  it('has no type-to-narrow rail filter (R10)', () => {
    for (const name of ['railQuery', 'shouldShowRailFilter', 'filterRailEntries', 'RAIL_FILTER_THRESHOLD', "'rail-filter'", '__all__']) {
      expect(js, name).not.toContain(name)
    }
  })

  it('keeps the sig short-circuit and the rail\'s scroll across its rebuild (R12)', () => {
    const body = fn('function renderRail()', '\n// the top bar')
    expect(body).toMatch(/if \(host\.dataset\.sig === sig\) return/)
    expect(body).toMatch(/host\.dataset\.sig = sig/)
    expect(body).toMatch(/const scrollTop = host\.scrollTop[\s\S]*host\.innerHTML = ''[\s\S]*host\.scrollTop = scrollTop/)
  })

  it('applies the visible-tab roving fallback in every responsive layout', () => {
    const body = fn('function renderRail()', '\n// the top bar')
    expect(body).toMatch(/if \(!tabs\.some\(\(tab\) => tab\.tabIndex === 0\) && tabs\[0\]\)/)
    expect(body).not.toMatch(/if \(tablet && !tabs\.some/)
  })

  it('promotes every programmatically focused project tab to the sole roving tab stop', () => {
    const promote = fn('function promoteProjectTab(', '\nfunction focusProjectTab(')
    expect(promote).toMatch(/if \(!projectTabIsOperable\(target\)\) return false/)
    expect(promote).toMatch(/querySelectorAll\('#rail \.rail-tab'\).*tabIndex = -1/)
    expect(promote).toMatch(/target\.tabIndex = 0/)
    expect(promote).toMatch(/target\.focus\(\)/)
    const restore = fn('function restoreProjectFocus(', '\n// R14: the Archived trigger')
    expect(restore).toMatch(/state\.kind === 'trigger'.*promoteProjectTab/s)
    expect(restore).toMatch(/state\.kind === 'tab'.*focusArchivedProjectControl/s)
    expect(restore).toMatch(/promoteProjectTab\(/)
    const close = fn('async function closeProjectAction(', '\nasync function reopenProjectAction(')
    expect(close).toMatch(/focusProjectTab\([^,]+,\s*generation\)/)
    const operable = fn('function projectTabIsOperable(', '\nfunction visibleProjectTabs(')
    // R17: no disclosure or narrow branch decides whether a mark can be reached
    expect(operable).not.toMatch(/layout|disclosure/i)
  })

  it('serializes project POSTs while reconciling confirmed and optimistic intents independently', () => {
    expect(js).toContain('let authoritativeClosed = []')
    expect(js).toContain('let loadGeneration = 0')
    expect(js).toContain('let appliedLoadGeneration = 0')
    expect(js).toContain('let appliedClosedGeneration = 0')
    expect(js).toContain('const projectMutationIntents = new Map()')
    expect(js).toContain('const confirmedProjectMutationIntents = new Map()')
    expect(js).toContain('const projectMutationQueues = new Map()')
    const loadBody = fn('async function load()', '\n// fix round 1 (hardening)')
    expect(loadBody).toContain('applyProjectMutationIntents()')
    const close = fn('async function closeProjectAction(', '\nasync function reopenProjectAction(')
    const reopen = fn('async function reopenProjectAction(', '\n// ── Agents (#197 part 2')
    for (const body of [close, reopen]) {
      expect(body).toMatch(/beginProjectMutation\(/)
      expect(body).toMatch(/await queueProjectMutation\(/)
      expect(body).toMatch(/await queueProjectMutation\([\s\S]*postJSON\([\s\S]*\)[\s\S]*if \(res !== null\)[\s\S]*refreshAuthoritativeProjectState/)
      expect(body).toMatch(/if \(!ownsProjectMutation\(/)
      expect(body).toMatch(/finishProjectMutation\([^)]*\)[\s\S]*applyProjectMutationIntents\(\)[\s\S]*forceRender\(\)/)
    }
    const apply = fn('function applyProjectMutationIntents()', '\nasync function queueProjectMutation(')
    expect(apply).toMatch(/new Set\(authoritativeClosed\)/)
    expect(apply).toMatch(/for \(const \[name, intent\] of confirmedProjectMutationIntents\)/)
    const retire = fn('function retireConfirmedProjectMutationIntents(', '\nfunction applyProjectMutationIntents(')
    expect(retire).toMatch(/completedLoadGeneration <= confirmed\.confirmedAfterLoad/)
    const wait = fn('function waitForAuthoritativeRefresh(', '\nasync function refreshAuthoritativeProjectState(')
    expect(wait).toMatch(/appliedClosedGeneration > afterGeneration/)
    expect(loadBody).toMatch(/if \(closedSnapshot !== null\)/)
    expect(loadBody).toMatch(/if \(generation < appliedLoadGeneration\) return false/)
  })

  it('reconciles projectFilter against the FULL project list so a closed project can still be peeked', () => {
    const body = fn('function renderRail()', '\n// the top bar')
    expect(body).toMatch(/if \(projectFilter && !projects\.includes\(projectFilter\)\)/)
    expect(body, 'reconciling against the OPEN list would evict the peek on sight')
      .not.toMatch(/!open\.includes\(projectFilter\)/)
  })

  it('row actions stay beside the tab and use the project tab as their keyboard path', () => {
    // .rail-tab is itself a <button role="tab">; a button may not contain
    // interactive content. The sibling action stays out of the roving order;
    // Delete/Backspace on the project tab is the keyboard path in every layout.
    const body = fn('function railRowEl(', '\n// Projects as vertical tabs')
    expect(body).toMatch(/wrap\.appendChild\(/)
    const action = fn('function railActionEl(', '\nfunction railRowEl(')
    expect(action).toContain('a.tabIndex = -1')
    expect(action).toMatch(/setAttribute\('aria-label'/)
  })

  it('wireTablist skips tabs inside a collapsed <details> and hidden tabs, or arrow keys focus invisible rows', () => {
    expect(fn('function wireTablist(', '\nfunction btn(')).toContain('details:not([open])')
    expect(fn('function wireTablist(', '\nfunction btn(')).toContain('!t.hidden')
  })

  // Agent cards step 1 (D1): no G key, hash or stale caller lands on the Agent cards while the mesh is off
  it('selectTab refuses the Agent cards with the mesh off, and navigateKeyboard focuses only a tab it selected', () => {
    expect(fn('function selectTab(', '\nfunction initTabs(')).toMatch(/id === 'cards' && !agentCardsShown\(\)\)\) return/)
    expect(fn('function navigateKeyboard(', '\nfunction initKeys(')).toContain('if (activeTab === destination) focusKeyboardPanel(')
  })

  it('the peek banner names the suppression instead of leaving two counts disagreeing', () => {
    const body = fn('function renderClosedBanner(', '\n// Projects as vertical tabs')
    expect(body).toContain('closed-banner')
    expect(body).toMatch(/textContent/)
    expect(body, 'a project name must never reach innerHTML').not.toMatch(/innerHTML/)
    expect(body).toMatch(/not included in your Needs you count\.`/)
    expect(body).not.toMatch(/Review queue/)
    expect(body).toMatch(/reopenProjectAction\(/)
    // rendered in the editable frame above the panel host, so EVERY tab explains itself
    expect(fn('function paintEditableSurfaces(', '\nfunction render(')).toContain('renderClosedBanner()')
  })

  it('the optimistic close/reopen revert comes from the authoritative snapshot', () => {
    const close = fn('async function closeProjectAction(', '\nasync function reopenProjectAction(')
    const reopen = fn('async function reopenProjectAction(', '\n// ── Agents (#197 part 2')
    for (const [name, body] of [['close', close], ['reopen', reopen]] as const) {
      expect(body, `${name} must not splice by index`).not.toMatch(/\.splice\(/)
      expect(body, `${name} must route through postJSON`).toMatch(/postJSON\('\/api\/projects\//)
      expect(body, `${name} must bail out on a failed write`).toMatch(/=== null/)
    }
    expect(close).not.toMatch(/lastData\.closed\s*=.*filter/)
    expect(reopen).not.toMatch(/lastData\.closed\s*=.*includes/)
    for (const body of [close, reopen]) {
      expect(body).toMatch(/finishProjectMutation\(/)
      expect(body).toMatch(/applyProjectMutationIntents\(\)/)
    }
  })
})

describe('closed-project css (issue #32)', () => {
  it('ships the fold, the row actions and the peek banner', () => {
    // release 2: the fold and its reopen arrow go; Archived is a trigger (R14), and release 4 opens the
    // archived projects in the launcher (C10), so the popover's rules go
    for (const rule of ['.rail-close', '.closed-banner', '.rail-row']) {
      expect(css, rule).toContain(rule)
    }
    expect(css).not.toContain('.closed-projects-popover')
  })

  it('keeps no sidebar project disclosure (R14)', () => {
    expect(css).not.toContain('.sidebar-shell .project-disclosure')
  })
})

// ── issue #38: `load()` is the poll's, `reloadAndPaint()` is the human's ──────
// The whole of #38 is one confusion between those two. `load()` repaints through
// `renderIfIdle()` — the §10 editable-surface gate — and one half-typed draft on
// another board means the human's own Send/Resolve/Archive gets NO LIST FRAME.
// The write landed (POST 200, row in the DB) and the viewer showed the old list
// indefinitely. Issue #39 later kept ambient signals live ahead of this gate.
//
// So there are exactly two shapes, and no third:
//   `load()`            — the poll's. Fetch, then ASK the gate. Two callers only:
//                         the boot call and setInterval.
//   `reloadAndPaint()`  — the human's. Fetch, then paint unconditionally.
//
// These are SOURCE pins because no runtime assertion can see them: a test can
// prove a click repaints, but only the text can prove the 3s interval was not
// "fixed" by wiring forceRender into load() — which would delete the gate and
// pass every behavioural test in test/dom/silent-send.test.ts. The
// anti-regression test at the foot of that file is the behavioural half; keep
// both, they fail for different mistakes.
describe('#38 · the poll keeps its gate, the human bypasses it', () => {
  it('the 3s interval still calls the GATED load(), not a painting variant', () => {
    const line = js.split('\n').map((l) => l.trim()).find((l) => l.startsWith('setInterval('))
    expect(line, 'no setInterval( statement found in app.js').toBeTruthy()
    expect(line).toBe('setInterval(load, 3000)')
    expect(line, 'the poll must never force a frame — that IS the gate').not.toMatch(/reloadAndPaint|forceRender/)
  })

  it('load() ends in renderIfIdle() and never forces a frame of its own', () => {
    const m = js.match(/async function load\(\)[\s\S]*?\n\}/)
    expect(m, 'load() not found').toBeTruthy()
    const body = m![0]
    expect(body).toContain('renderIfIdle()')
    expect(body, 'forcing a frame inside load() deletes the §10 gate for the poll too').not.toContain('forceRender')
  })

  it('refreshes ambient signals before the draft gate, but defers everything during a held press (#39)', () => {
    const body = sourceFn('function renderIfIdle()', '\n// called whenever a draft may have cleared')
    expect(body).toMatch(/if \(pressHeld\([^)]*\)\)[\s\S]*const frame = paintAmbient\(\)[\s\S]*shouldDeferRender\(/)
    // focus resting in Home's lanes holds nothing: the list of asks shares the page (UX pass, slice 2)
    expect(body).not.toContain('dashboardInteractionActive')

    const ambient = sourceFn('function paintAmbient()', '\nfunction paintEditableSurfaces(')
    // #411, #454: the Dashboard (its session panel holds the composer) is ambient
    // too, so a composer's status moves under an unrelated draft
    for (const call of ['applyBadge()', 'renderRail()', 'renderAgentStrip(', 'renderDashboardAmbient(', 'setCount(']) {
      expect(ambient, `${call} must stay outside the draft gate`).toContain(call)
    }

    const editable = sourceFn('function paintEditableSurfaces(', '\nfunction render(')
    expect(editable).not.toContain('renderDashboardAmbient(')
    for (const call of ['renderNeedsYou(', 'renderFind(', 'renderBoards(']) {
      expect(editable, `${call} must stay protected by the draft gate`).toContain(call)
    }
  })

  // The design's REJECTED option (a), pinned at the edit site. `openRows` is the
  // boards matrix's multi-open Set: unbounded, NEVER pruned, no single-open
  // discipline and no reconciliation — strandable by pagination, the archived
  // fold, the rail filter, hideCompleted and any agent board_upsert that drops a
  // row. Feeding it to the gate freezes every editable list and lights
  // #pauseHint for as long as any row is open, which is the C1 bug reconcileOpenRow
  // exists to close. It reads like a consistency cleanup ("openRowId is in there,
  // why isn't openRows?"), it is one line, and before this pin it passed the whole
  // suite. The behavioural half — the freeze, measured — is
  // test/dom/press-guard.test.ts's "the REJECTED fix" block; keep both. This one
  // fails at the declaration with the reason attached, that one fails with the cost.
  it('openRows is never fed to the §10 gate — the C1 freeze is one line away', () => {
    const m = js.match(/function suspendState\(\)[\s\S]*?\n\}/)
    expect(m, 'suspendState() not found').toBeTruthy()
    expect(m![0], 'openRows in suspendState() freezes every editable surface while any matrix row is expanded')
      .not.toContain('openRows')
    // …and not by the back door either: shouldDeferRender's argument is the same gate.
    const gate = js.match(/function renderIfIdle\(\)[\s\S]*?\n\}/)
    expect(gate, 'renderIfIdle() not found').toBeTruthy()
    expect(gate![0], 'the press guard is the boards panel\'s protection — openRows is not').not.toContain('openRows')
  })

  it('reloadAndPaint() awaits load() first, so the frame paints the SERVER state', () => {
    const m = js.match(/async function reloadAndPaint\(\)[\s\S]*?\n\}/)
    expect(m, 'reloadAndPaint() not found').toBeTruthy()
    expect(m![0]).toMatch(/await load\(\)[\s\S]*forceRender\(\)/)
  })

  it('restores queue geometry only after shortcut decoration has finalized the frame', () => {
    const body = sourceFn('function render()', '\n// one age vocabulary')
    expect(body).toMatch(/const restoreQueueView = paintEditableSurfaces\(frame\)/)
    expect(body).toMatch(/keyboardUI\?\.refresh\(\)[\s\S]*restoreQueueView\(\)/)
    const editable = sourceFn('function paintEditableSurfaces(', '\nfunction render(')
    expect(editable).toMatch(/const restoreQueueView = renderNeedsYou\(/)
    expect(editable).toContain('return restoreQueueView')
    const queue = sourceFn('function renderNeedsYou(', '\nfunction renderOrphanedDrafts(')
    expect(queue).toMatch(/resizeReplyEditor\(editor\)[\s\S]*cardScrollHost\(restoredCard\)\.scrollTop/)
    expect(js).toMatch(/if \(editor\.isConnected && !editor\.style\.height\) resizeReplyEditor\(editor\)/)
  })

  it('every write a click initiates goes through it — one bare load() survives, the boot call', () => {
    // A bare `load()` as the last statement of a successful POST handler is
    // precisely the #38 defect, and it hid in EIGHT call sites (row annotate,
    // reply, resolve/dismiss, item note, archive, un-archive, close/reopen
    // project). setInterval passes `load` by reference, so it is not a call
    // expression and never matches here.
    const lines = js.split('\n').map((l) => l.trim())
    const bare = lines
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => /^load\(\);?$/.test(line))
    expect(bare.length, `un-painted load() calls survive: ${JSON.stringify(bare)}`).toBe(1)
    // …and it is the boot call: the very next statement is the poll itself.
    expect(lines[bare[0]!.n]).toBe('setInterval(load, 3000)')

    // The awaited form belongs to reloadAndPaint and nowhere else — an `await
    // load()` anywhere else is the same defect wearing a keyword. One exception
    // (#636): a refused row send reads the current row mid-write, to decide
    // whether to send again; every path after it still ends in reloadAndPaint.
    const awaited = lines
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => /^(?:const loaded = )?await\s+load\(\);?$/.test(line))
    const midWrite = awaited.filter(({ n }) => lines[n] === 'if (!owns()) {')
    expect(midWrite.length, 'the #636 re-read of a refused row send').toBe(1)
    const ending = awaited.filter((entry) => !midWrite.includes(entry))
    expect(ending.length, `stray await load(): ${JSON.stringify(ending)}`).toBe(1)
    expect(lines[ending[0]!.n - 2]).toBe('async function reloadAndPaint() {')
  })
})

describe('release 6: the Handoffs and Review queue dialogs are gone (D1)', () => {
  const page = (name: string) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8')

  it('has no Handoffs dialog, code or style', () => {
    const app = page('app.js')
    expect(page('index.html')).not.toMatch(/id="relaybox"|class="relay-(?!settings)/)
    for (const name of [
      'relayOpen', 'openRelay', 'closeRelay', 'renderRelay', 'renderRelayLane', 'initRelay', 'relayCardEl', 'relayEntity',
      'relayTitle', 'relayProject', 'relaySummaryText', 'relayPickupChip', 'focusRelayEntry', 'jumpToCard',
      'knownOutcomes', 'agentFollowupChip',
    ]) expect(app, name).not.toMatch(new RegExp(`\\b${name}\\b`))
    expect(app).not.toMatch(/relaybox|relay-btn|data-relay-lane/)
    expect(page('style.css').match(/#relaybox|\.relay-(?!settings)[\w-]+/g) ?? []).toEqual([])
    expect(page('selection.js')).not.toContain('data-relay-lane')
  })

  it('has no Review queue dialog, hold line, code or style', () => {
    const app = page('app.js')
    const css = page('style.css')
    expect(page('index.html')).not.toMatch(/id="lightbox"|class="lb-|Review queue/)
    for (const name of [
      'triageDeck', 'triageReturnFocus', 'buildDeck', 'openTriage', 'closeTriage', 'renderTriage', 'initTriage',
      'triageRemoveEntry', 'triageEntryKey', 'captureTriageFocus', 'restoreTriageFocus', 'captureTriageReturnFocus',
      'restoreTriageReturnFocus', 'triageActionMix', 'triageHeld', 'triageHoldText', 'paintTriageHold', 'holdTriage',
      'revealHeldDraft', 'heldDraftRecoveries', 'deckEntryAt', 'deckOpen', 'deckNext', 'deckPrev', 'closeDeck', 'triageOwnsKey',
      'classifyLiveness',
    ]) expect(app, name).not.toMatch(new RegExp(`\\b${name}\\b`))
    expect(app).not.toMatch(/lightbox|triage-btn|triage-hold|lb-(?!row-card)[a-z]|Review queue|Handoffs/)
    expect(css.match(/#lightbox|\.triage-[\w-]+|\.lb-(?!row-card)[\w-]+/g) ?? []).toEqual([])
    expect(page('keys.js')).not.toMatch(/deck|lb-close|relay-close/i)
    // D1 keeps these: Home's plan-row card and the keyboard's front plan row
    expect(app).toMatch(/\bfunction rowCardEl\(b, r, \{/)
    expect(app).toMatch(/\bfunction findEntryData\(e\)/)
    expect(css).toMatch(/\.lb-row-card/)
  })
})
