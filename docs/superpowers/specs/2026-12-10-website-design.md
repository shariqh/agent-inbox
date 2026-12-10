# Design: the Agent Inbox website

Status: proposed on 2026-12-10, not built. The owner picked the layout, the look and the paid line.
Everything marked "(my call)" is the author's choice, for the owner to check.

## Why

The page was written around version 2.6. It sells an inbox for terminal agents ("Stop checking every
terminal."). Since then Agent Inbox gained agent cards that speak A2A, other Macs, and sharing one
project with someone else. The owner's words for what it is becoming: "a hub for collaboration across
your agents for people and agents as a leading a2a standard", and he wants the page to be more fun.

## Goals

- A visitor understands in one screen that people and agents work together here.
- One page speaks to three readers: people who run several agents, people who work with others, and
  people who build agents.
- The fun comes from something to do: a demo at the top that a visitor can use.
- Every claim is true of the released app.

## Not goals

- More than one page. The public site copies a single page with its vendored scripts.
- Prices, sign-up, or accounts.
- Changes to the app.

## What would make it fail

- Promising what is not shipped without saying so.
- Reading like a list of features, or like a wall of text.
- Saying "conformant" or "certified" about A2A. The conformance page says "implement", and so do we.
- Using the phrase "Agent HQ", which is another company's product.

## Approaches

| | What | Trade-off |
|---|---|---|
| **One story, three chapters (picked)** | One promise, then Your agents, Your people, Open standards | Everyone reads one story; a builder scrolls or jumps to theirs |
| Three doors | Three big cards at the top, one per reader | Fastest to your own part, but the page reads like a menu |
| Today, now, next | The page walks through time | Most honest about maturity, but the forward look comes last |

For the look, the owner chose between two drawn pages: **A, today's style** (picked), and B, a drawn
headquarters building. A keeps the palette, the type and the 3D globe people already know.

Two ways to build it:

- **Rewrite `marketing/index.html` in place (my call).** Keep the palette, the logo, the theme control
  and the vendored Three.js, and replace the sections. Hosting, the copy job and the release's
  version bump keep working.
- Start a new page with a build tool. Easier to grow, but hosting and the copy job would both have to
  change for one page.

## The page

The approved mockup is in [`assets/2026-12-10-website/`](assets/2026-12-10-website/). Its layout, order
and words are the starting point; where it disagrees with this document, this document wins.

1. **Header:** logo, Your agents, Your people, Open standards, Questions, theme control, Download.
2. **Promise:** "Where people and agents work together." One sentence, **Download** and **Add your
   agent** buttons, and three links that jump to the chapters. The globe sits behind, and the demo
   beside it.
3. **Chapter 1, Your agents:** answer with a tap, see what everyone is doing, message a session or
   start one, add agents with a card.
4. **Chapter 2, Your people:** use your other Mac, share one project, open the files too.
5. **Chapter 3, Open standards:** A2A, MCP, your Inbox is a file on your computer, the code is open,
   and the list of the eleven A2A operations, with the five that only answer "not supported" marked.
6. **Where it's going,** marked "Not available yet": reach your Inbox from Claude on the web without
   running your own relay (see "What the page may say"); share with people beyond your own network.
   Then: "The app stays free and open source. Some hosted features
   will be part of a paid plan." No prices, no dates.
7. **Get started:** Download, and Add your agent.
8. **Questions:** is it free, which agents work with it, where is my data kept, what does the other
   person need.
9. **Footer:** "An independent app by Shariq Hirani.", Source code, Documentation, Releases.

Gone from today's page (my call): the maintainer's usage numbers, which no longer match what the page
is about; the feature tabs; the source-build commands, which move behind the Documentation link; and
the line that Agent Inbox "doesn't call a model or run a hosted service", which is now too broad: agents
it ships can call a model server you set up, and an Inbox can connect to a relay.

### The demo

Three sample asks, one at a time, answered with one tap. Each waiting ask is a larger dot around the
globe, and an answer sends its dot into the middle. **Look underneath** shows what travels:

| Ask | Underneath |
|---|---|
| A Claude Code session asks about a booking form | MCP: a `flag` call, then `pending` returns the answer |
| A Claude Code session asks whether to send a report to Proofreader, an agent you added | A2A 1.0: `SendMessage`, then a task in `TASK_STATE_COMPLETED` |
| A Claude Code session in the shared project asks which photo to use, and your friend can answer too | Neither: your friend's Mac is paired with yours |

The mockup is wrong about the last two. There, the agent card and the friend appear to ask. An agent
card does not ask, and a person you share with can only read and answer, so a session asks in all
three: the sender shown is Claude Code, with Proofreader or the friend named in the question. `friend@example.com`
is a sample address and may stay. All data is made up and labelled "Sample data", and nothing leaves the page.

### What the page may say

| Claim | Say | Because |
|---|---|---|
| A2A | "The local agents implement A2A 1.0 over JSON-RPC 2.0" and "All eleven operations get an answer" | `docs/a2a-conformance.md`; agents added from elsewhere are not covered |
| Add your agent | "Add an A2A agent by its card address", with a link to what the agent needs, on GitHub | `docs/mesh-call.md`; not every A2A agent will work |
| Starting a session | "On a Mac, start a Copilot CLI session" | README: macOS preview, Copilot CLI only |
| Other Macs | "Over Tailscale", marked as a preview | README: macOS preview |
| Google Drive | "Connect your Google Drive" | Needs the released Mac app |
| Sharing a project | "They see only the projects you pick, and can read and answer there" | Released in 3.7.0 |
| Claude on the web | "Not available yet" means no relay is offered to the public | The app's side ships and `docs/relay.md` lets anyone run a relay, so the line says "without running your own" |
| Where data is kept | "In a file on your own computer, with no telemetry. Your agents still send text to the AI models they use, and files go to your Google Drive if you connect it." | Agrees with the README |
| What it runs on | "Mac and Linux" for the app; the rows above that say "preview" or "Mac" are the exceptions | README |
| Which agents | Claude Code, Copilot CLI and opencode, plus A2A agents you add | README |
| Add command | No command on the page; the app's **Add by address** steps instead | `meshctl` is not installed as a command; it runs from a checkout |

## Constraints

- One HTML file with its styles, scripts and data inside (the mockup's separate `demo.js` moves inside), plus the vendored Three.js as it is. No
  third-party requests, no new vendored files, and no server.
- The public repository's rule: no real names but the footer credit, and no real hosts or accounts.
- Light by default, with a dark theme. No sideways scrolling from 320 px wide. Works by keyboard.
- With reduced motion, the globe holds still and answers do not animate. Without Three.js or WebGL, the
  page and the demo still work.
- The version shows in one place. Today a person edits it at each release and a test holds it to a
  written-out number; the new test compares it with `package.json` instead.

## Testing

- `test/dom/marketing.test.ts` is rewritten with the page. The tests for vendoring, the hero's
  fallback and motion, no third-party requests, the theme control, the artwork and the narrow layout
  stay. The tests for removed sections go.
- New tests: the demo's three asks, answering, starting again, and Look underneath; the in-page links
  all land; the future part is marked; the paid line appears only in the future part and in "Is it free?"; and the
  words "conformant", "certified" and "Agent HQ" never appear.
- Real pictures before merging, for the owner: the first screen in light and dark, the whole page, a phone, and
  Look underneath.

## Going live

1. The page merges here after the owner has seen the pictures.
2. The site's copy job opens a pull request in the site's own repository. An older copy request is
   still open there and blocks new ones, so it has to be closed first, with the owner's yes.
3. The owner merges the new one, and the site deploys.

## Left to the builder

The exact words within each section, the globe's motion, the markup and the styles, how the demo's
script is organised, and how the current tests are split.
