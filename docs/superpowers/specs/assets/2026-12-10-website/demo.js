// The small working demo. All data is made up; nothing leaves the page.
(() => {
  const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const ASKS = [
    {
      id: 'studio', from: 'Claude Code', kind: 'Coding session', where: 'studio', who: 'agent',
      ask: 'Should the booking form ask for a phone number?',
      why: 'The form is ready except for this one field.',
      options: [
        { label: 'No, email is enough', rec: true, result: 'Claude Code has your answer and is finishing the form.' },
        { label: 'Yes, ask for both', result: 'Claude Code has your answer and is adding the field.' },
      ],
      under: {
        ends: ['Claude Code', 'MCP', 'Your Inbox'],
        say: 'MCP is a common way for an AI app to use an outside tool. Here, the session called a tool named <b>flag</b> to ask you.',
        before: `tools/call
{ "name": "flag", "arguments": {
    "kind": "question",
    "title": "Should the form ask for a phone number?",
    "options": [{ "label": "No, email is enough" }, …] } }`,
        after: o => ({ say: 'It reads your answer back over the same connection, with a tool named <b>pending</b>.', code: `tools/call
{ "name": "pending" }

result
{ "items": [{ "reply": "${o.label}" }] }` }),
      },
    },
    {
      id: 'lab', from: 'Proofreader', kind: 'Agent card', where: 'lab', who: 'card',
      ask: 'Send the lab report to Proofreader?',
      why: 'Proofreader is an agent you added. It checks spelling and grammar.',
      options: [
        { label: 'Send it', rec: true, sent: true, result: 'Proofreader finished. Four typos are fixed.' },
        { label: 'Not yet', result: 'Nothing was sent. The report waits for you.' },
      ],
      under: {
        ends: ['Your session', 'A2A 1.0', 'Proofreader'],
        say: 'A2A is a common way for one agent to hand work to another. When you say yes, this request goes to Proofreader as JSON-RPC, a plain format for asking and replying.',
        before: `{ "jsonrpc": "2.0", "id": 1,
  "method": "SendMessage",
  "params": { "message": {
    "messageId": "m-1", "role": "ROLE_USER",
    "parts": [{ "text": "Please proofread…" }] } } }`,
        after: o => o.sent
          ? { say: 'Proofreader did the work and sent back a finished task.', code: `{ "jsonrpc": "2.0", "id": 1,
  "result": { "task": {
    "id": "t-1",
    "status": { "state": "TASK_STATE_COMPLETED" } } } }` }
          : { say: 'You said not yet, so no A2A request was made.' },
      },
    },
    {
      id: 'garden', from: 'friend@example.com', short: 'Your friend', kind: 'Shared project', where: 'garden', who: 'person',
      ask: 'Which photo goes on the garden page?',
      why: 'You share this project, so your friend sees the same question on their own Mac.',
      options: [
        { label: 'Let my friend pick', rec: true, friend: true, result: 'Your friend picked the pond, from their own Mac.' },
        { label: 'The tomatoes', result: 'The tomatoes it is. Your friend sees your answer too.' },
      ],
      under: {
        ends: ['Friend’s Mac', 'Paired', 'Your Inbox'],
        say: 'Your friend’s answer uses neither MCP nor A2A. Their Mac is paired with yours over Tailscale, a private network app, and it can open only the projects you share.',
        after: o => o.friend
          ? { say: 'The answer is saved in the Inbox file on your own Mac. The agent picks it up there.' }
          : { say: 'You answered on your own Mac this time, so nothing had to travel between the two.' },
      },
    },
  ];

  const $ = id => document.getElementById(id);
  const box = $('ask'), queue = $('queue'), under = $('under'), sw = $('under-switch'), live = $('live'), count = $('count');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let at = 0, answers = [], timer = 0, shown = false;
  const tell = (type, extra) => document.dispatchEvent(new CustomEvent('demo', { detail: { type, id: ASKS[at]?.id, ...extra } }));
  const left = () => ASKS.length - answers.filter(Boolean).length;

  function drawQueue() {
    count.textContent = left() ? `${left()} waiting` : 'All answered';
    queue.innerHTML = ASKS.map((a, i) => {
      const done = answers[i], state = done ? 'done' : i === at ? 'now' : 'next';
      return `<li class="is-${state}"><i class="face face-${a.who}" aria-hidden="true"></i><span class="q-from">${a.short || a.from}</span><span class="q-state">${done ? 'Answered' : i === at ? 'Asking now' : 'Waiting'}</span></li>`;
    }).join('');
  }
  function wire(ends, back) {
    return `<div class="wire${back ? ' is-back' : ''}"><span>${ends[0]}</span><em>${ends[1]}</em><span>${ends[2]}</span></div>`;
  }
  function drawUnder() {
    const a = ASKS[at], o = answers[at];
    if (!a) {
      under.innerHTML = `<div class="u-col"><p class="u-title">What travelled</p>${ASKS.map((x, i) => {
        const none = (x.id === 'lab' && !answers[i].sent) || (x.id === 'garden' && !answers[i].friend);
        return none ? '' : wire(x.under.ends);
      }).join('')}</div><div class="u-col"><p>Sessions talk to your Inbox over MCP. Agents talk to each other over A2A. People come in through a paired Mac.</p></div>`;
      return;
    }
    const u = a.under, r = o && u.after(o);
    const code = r ? r.code : u.before;
    under.innerHTML = `<div class="u-col"><p class="u-title">${o ? 'After your answer' : 'Underneath this ask'}</p>${wire(u.ends, !!o)}<p>${r ? r.say : u.say}</p></div>` +
      (code ? `<div class="u-col"><pre tabindex="0" aria-label="Sample message">${esc(code)}</pre><p class="u-note">${a.id === 'lab' && !o ? 'Not sent yet. ' : ''}Shortened to fit.</p></div>`
            : `<div class="u-col u-plain"><p class="u-none">No agent message to show here.</p></div>`);
  }
  function draw(focus) {
    const a = ASKS[at];
    box.classList.remove('is-answered');
    if (!a) {
      box.className = 'ask is-clear';
      box.innerHTML = `<h3 tabindex="-1">Nothing else needs you.</h3><p class="why">You answered three asks from three places without going to look for any of them.</p><div class="opts"><button type="button" class="opt" id="again">Start again</button></div>`;
      $('again').onclick = () => { at = 0; answers = []; draw(true); };
      live.textContent = 'All three asks are answered.';
      tell('clear');
    } else {
      box.className = 'ask is-in';
      box.innerHTML = `<div class="ask-top"><i class="face face-${a.who}" aria-hidden="true"></i><span class="ask-from"><b>${a.from}</b><span>${a.kind}</span></span><span class="ask-where">${a.where}</span></div>
        <h3 tabindex="-1">${a.ask}</h3><p class="why">${a.why}</p>
        <div class="opts">${a.options.map((o, i) => `<button type="button" class="opt${o.rec ? ' is-rec' : ''}" data-i="${i}">${o.label}</button>`).join('')}</div>`;
      box.querySelectorAll('.opt').forEach(b => b.onclick = () => answer(a.options[b.dataset.i]));
      tell('show');
    }
    drawQueue(); drawUnder();
    if (focus) box.querySelector('h3').focus({ preventScroll: true });
  }
  function next() { clearTimeout(timer); at += 1; draw(true); }
  function answer(o) {
    answers[at] = o;
    box.classList.add('is-answered');
    box.querySelector('.opts').innerHTML = `<p class="picked"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg><span><b>${o.label}</b>${o.result}</span></p><button type="button" class="opt next" id="next">${at < ASKS.length - 1 ? 'Next ask' : 'Finish'}</button>`;
    $('next').onclick = next;
    $('next').focus({ preventScroll: true });
    live.textContent = `${o.label}. ${o.result}`;
    tell('answer');
    drawQueue(); drawUnder();
    // With “Look underneath” on, wait for the visitor: there is something to read.
    if (!shown) timer = setTimeout(next, 2600);
  }
  sw.onclick = () => {
    shown = !shown;
    sw.setAttribute('aria-checked', shown);
    under.hidden = !shown;
    if (shown) clearTimeout(timer);
    tell('under', { on: shown });
  };
  draw();
})();

(() => {
  const root = document.documentElement, b = document.getElementById('theme');
  const say = () => b.setAttribute('aria-label', root.dataset.theme === 'dark' ? 'Switch to light' : 'Switch to dark');
  b.onclick = () => { root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark'; say(); };
  say();
})();
