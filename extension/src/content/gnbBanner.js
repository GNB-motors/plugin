/**
 * GNB Edge in-page banner (content scripts, ISOLATED world).
 * ───────────────────────────────────────────────────────────
 * One small card in the top-right corner of a fleet portal tab that tells the
 * user what GNB Edge is doing there: connecting, connected (you may close the
 * tab), or what to do next. It lives in a closed Shadow DOM so the portal's CSS
 * cannot touch it and the portal's scripts cannot read it.
 *
 * Text is set with textContent only — titles and bodies can carry server error
 * messages, which must never be parsed as HTML. Never pass a token in here.
 */

const HOST_ID = 'gnb-edge-banner';

const TONES = {
  progress: '#1e3a8a',
  ok: '#15803d',
  warn: '#b45309',
  err: '#b91c1c',
};

const CSS = `
:host { all: initial; }
.card {
  position: fixed; top: 16px; right: 16px; z-index: 2147483647;
  box-sizing: border-box; width: 360px; max-width: calc(100vw - 32px);
  display: grid; grid-template-columns: auto 1fr auto; gap: 4px 12px; align-items: start;
  padding: 14px 14px 14px 16px; border-radius: 12px; background: #fff; color: #0f172a;
  border: 1px solid #e2e8f0; border-left: 4px solid var(--tone);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
  font: 13px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  animation: gnb-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.mark {
  grid-row: 1 / span 3; width: 22px; height: 22px; margin-top: 1px; border-radius: 50%;
  display: grid; place-items: center; background: var(--tone); color: #fff;
  font-weight: 700; font-size: 13px;
}
.spin {
  box-sizing: border-box; background: transparent; border: 2.5px solid #c7d2fe;
  border-top-color: var(--tone); animation: gnb-spin 800ms linear infinite;
}
.brand { font-size: 11px; font-weight: 600; letter-spacing: 0.04em; color: #64748b; text-transform: uppercase; }
.title { grid-column: 2; font-size: 15px; font-weight: 600; color: #0f172a; }
.body { grid-column: 2; color: #334155; }
.count { grid-column: 2; margin-top: 4px; font-weight: 600; color: var(--tone); }
.close {
  grid-column: 3; grid-row: 1; width: 24px; height: 24px; margin: -4px -4px 0 0; padding: 0;
  border: 0; border-radius: 6px; background: transparent; color: #64748b; cursor: pointer;
  font: 18px/1 system-ui, sans-serif;
}
.close:hover { background: #f1f5f9; color: #0f172a; }
.close:focus-visible { outline: 2px solid var(--tone); outline-offset: 1px; }
@keyframes gnb-in { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
@keyframes gnb-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .card { animation: none; }
  .spin { animation: none; border-color: var(--tone); }
}
`;

let current = null; // { host, timers: [] }

function clearTimers() {
  if (!current) return;
  for (const t of current.timers) clearTimeout(t);
  current.timers = [];
}

/** Remove the banner, if one is showing. */
export function hideGnbBanner() {
  if (!current) return;
  clearTimers();
  current.host.remove();
  current = null;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  return node;
}

/**
 * Show (or replace) the banner.
 * @param {{ tone?: 'progress'|'ok'|'warn'|'err', title: string, body?: string,
 *           autoHideMs?: number, closeAfterMs?: number,
 *           onCountdownEnd?: () => void }} opts
 */
export function showGnbBanner(opts) {
  const { title, body, autoHideMs, closeAfterMs, onCountdownEnd } = opts || {};
  const tone = TONES[opts?.tone] ? opts.tone : 'progress';
  hideGnbBanner();
  hideGnbCard();

  const host = el('div');
  host.id = HOST_ID;
  const root = host.attachShadow({ mode: 'closed' });
  const style = el('style', null, CSS);
  const card = el('div', 'card');
  card.setAttribute('role', tone === 'err' ? 'alert' : 'status');
  card.setAttribute('aria-live', tone === 'err' ? 'assertive' : 'polite');
  card.style.setProperty('--tone', TONES[tone]);

  const mark = el(
    'span',
    tone === 'progress' ? 'mark spin' : 'mark',
    { ok: '✓', warn: '!', err: '!' }[tone] ?? ''
  );
  mark.setAttribute('aria-hidden', 'true');
  const close = el('button', 'close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close GNB Edge message');
  close.addEventListener('click', () => hideGnbBanner());

  card.append(mark, el('div', 'brand', 'GNB Edge'), close, el('div', 'title', title));
  if (body) card.append(el('div', 'body', body));
  root.append(style, card);
  (document.body || document.documentElement).append(host);

  current = { host, timers: [] };
  const mine = current;

  if (Number.isFinite(closeAfterMs) && closeAfterMs > 0) {
    let left = Math.ceil(closeAfterMs / 1000);
    const count = el('div', 'count', `Closing in ${left} s`);
    card.append(count);
    const tick = () => {
      if (current !== mine) return; // replaced or closed meanwhile
      left -= 1;
      if (left > 0) {
        count.textContent = `Closing in ${left} s`;
        mine.timers.push(setTimeout(tick, 1000));
        return;
      }
      count.textContent = 'Closing…';
      if (typeof onCountdownEnd === 'function') onCountdownEnd();
    };
    mine.timers.push(setTimeout(tick, 1000));
  } else if (Number.isFinite(autoHideMs) && autoHideMs > 0) {
    mine.timers.push(
      setTimeout(() => {
        if (current === mine) hideGnbBanner();
      }, autoHideMs)
    );
  }
}

// ─── Guide / success card ────────────────────────────────────────────────────
// A bigger card for a sign-in tab GNB Edge opened: the steps to follow, or the
// "connected, closing in N s" confirmation. Same rules as the banner: closed
// Shadow DOM, textContent and createElementNS only, never innerHTML.

const CARD_HOST_ID = 'gnb-edge-card';
const SVG_NS = 'http://www.w3.org/2000/svg';

const CARD_CSS = `
:host { all: initial; }
.wrap {
  position: fixed; top: 22px; right: 22px; z-index: 2147483647;
  box-sizing: border-box; width: 340px; max-width: calc(100vw - 32px);
  background: #fff; color: #0f1b33; border-radius: 16px; overflow: hidden;
  box-shadow: 0 18px 44px rgba(15, 27, 51, 0.24);
  font: 14px/1.4 'DM Sans', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  animation: gnb-card-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.art { position: relative; height: 120px; }
.art svg { display: block; width: 100%; height: 120px; }
.min {
  position: absolute; top: 8px; right: 8px; width: 28px; height: 28px; padding: 0;
  border: 0; border-radius: 8px; background: rgba(255, 255, 255, 0.9); color: #0f1b33;
  cursor: pointer; font: 600 15px/1 system-ui, sans-serif;
}
.min:focus-visible { outline: 2px solid #0f1b33; outline-offset: 1px; }
.body { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 12px; }
.title { margin: 0; font-size: 20px; line-height: 1.2; font-weight: 700; }
.steps { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 10px; }
.step { display: flex; gap: 10px; }
.num {
  flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center;
  font-size: 12px; font-weight: 700; background: #e3e9f5; color: #55617a;
}
.step[data-state='done'] .num { background: #dff3e8; color: #16734a; }
.step[data-state='now'] .num { background: #1f5ae0; color: #fff; }
.step-text { font-weight: 500; color: #55617a; }
.step[data-state='now'] .step-text { font-weight: 700; color: #0f1b33; }
.step-sub { display: block; font-size: 13px; color: #55617a; font-weight: 400; }
.warn { margin: 0; padding: 10px 12px; border-radius: 10px; background: #fff4d6; font-size: 13px; }
.text { margin: 0; }
.count-row { display: flex; justify-content: space-between; font-size: 13px; }
.bar { height: 8px; border-radius: 4px; background: #e3e9f5; margin-top: 6px; overflow: hidden; }
.fill { height: 8px; border-radius: 4px; background: #1f5ae0; width: 100%;
  animation: gnb-card-shrink var(--gnb-dur, 0ms) linear forwards; }
.btns { display: flex; gap: 10px; }
.btn {
  min-height: 44px; padding: 0 16px; border-radius: 10px; font: inherit; font-weight: 600;
  cursor: pointer; border: 1px solid #c6cfdf; background: #fff; color: #0f1b33; flex: 1;
}
.btn[data-primary='true'] { border: 0; background: #1f5ae0; color: #fff; }
.btn:focus-visible { outline: 2px solid #1f5ae0; outline-offset: 2px; }
.head { display: none; align-items: center; gap: 10px; padding: 8px 10px 8px 14px; }
.head .mini { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.head .expand { position: static; flex: none; }
.wrap[data-minimised='true'] { width: auto; }
.wrap[data-minimised='true'] .art,
.wrap[data-minimised='true'] .body { display: none; }
.wrap[data-minimised='true'] .head { display: flex; }
@keyframes gnb-card-in { from { opacity: 0; transform: translateY(-8px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .wrap { animation: none; }
  .fill { animation: none; width: 62%; }
}
`;

let currentCard = null; // { host, timers: [] }

function clearCardTimers() {
  if (!currentCard) return;
  for (const t of currentCard.timers) clearTimeout(t);
  currentCard.timers = [];
}

/** Remove the card, if one is showing. */
export function hideGnbCard() {
  if (!currentCard) return;
  clearCardTimers();
  currentCard.host.remove();
  currentCard = null;
}

function svg(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, String(value));
  return node;
}

/** The truck on the road. `truckX` moves it: left while signing in, right when done. */
function buildArt(truckX) {
  const root = svg('svg', { viewBox: '0 0 340 120', 'aria-hidden': 'true' });
  root.append(
    svg('rect', { width: 340, height: 120, fill: '#1f5ae0' }),
    svg('circle', { cx: 286, cy: 34, r: 15, fill: '#ffc53d' }),
    svg('path', { d: 'M0 68 Q61.2 28 129.2 62 T251.6 54 T340 60 V120 H0z', fill: '#3a72ee' }),
    svg('path', { d: 'M0 84 Q102 58 190.4 82 T340 76 V120 H0z', fill: '#184bc2' }),
    svg('rect', { y: 96, width: 340, height: 24, fill: '#0f2b73' }),
    svg('path', {
      d: 'M0 110H340',
      stroke: '#fff',
      'stroke-opacity': 0.75,
      'stroke-width': 2,
      'stroke-dasharray': '16 13',
    })
  );
  const truck = svg('g', { transform: `translate(${truckX} 64) scale(0.95)` });
  truck.append(
    svg('ellipse', { cx: 62, cy: 47, rx: 64, ry: 4, fill: '#0b1f52', opacity: 0.28 }),
    svg('rect', { x: 0, y: 4, width: 82, height: 32, rx: 3, fill: '#ffffff' }),
    svg('rect', { x: 0, y: 26, width: 82, height: 10, rx: 2, fill: '#0b1f52', opacity: 0.1 }),
    svg('path', {
      d: 'M14 4v32M28 4v32M42 4v32M56 4v32M70 4v32',
      stroke: '#0b1f52',
      'stroke-opacity': 0.14,
      'stroke-width': 1.5,
    }),
    svg('path', { d: 'M86 10h20q6 0 8 6l5 12q1 2 1 4v4H86z', fill: '#ffc53d' }),
    svg('path', { d: 'M93 15h12q3 0 4 3l3 8H93z', fill: '#163a94' }),
    svg('rect', { x: 84, y: 34, width: 38, height: 5, rx: 2, fill: '#e09a12' }),
    svg('rect', { x: 0, y: 36, width: 86, height: 4, fill: '#0b1f52' })
  );
  for (const cx of [16, 30, 68, 104]) {
    truck.append(
      svg('circle', { cx, cy: 41, r: 7, fill: '#0b1f52' }),
      svg('circle', { cx, cy: 41, r: 2.8, fill: '#c9d4ec' })
    );
  }
  root.append(truck);
  return root;
}

/**
 * Show (or replace) the guide / success card.
 * @param {{ title: string, steps?: Array<{ text: string, sub?: string, state?: 'done'|'now'|'todo' }>,
 *           warning?: { lead?: string, text?: string }|string, body?: string,
 *           art?: 'guide'|'done'|false, buttons?: Array<{ label: string, action?: string, primary?: boolean }>,
 *           closeAfterMs?: number, countdownLabel?: string,
 *           onAction?: (action: string) => void, onCountdownEnd?: () => void }} opts
 */
export function showGnbCard(opts) {
  const {
    title,
    steps,
    warning,
    body,
    art = 'guide',
    buttons,
    closeAfterMs,
    countdownLabel = 'This tab closes by itself',
    onAction,
    onCountdownEnd,
  } = opts || {};

  hideGnbBanner();
  hideGnbCard();

  const host = el('div');
  host.id = CARD_HOST_ID;
  const root = host.attachShadow({ mode: 'closed' });
  const wrap = el('div', 'wrap');
  wrap.setAttribute('role', 'status');
  wrap.setAttribute('aria-live', 'polite');
  wrap.setAttribute('aria-label', 'GNB Edge guide');

  const mini = el('div', 'mini', title);
  const minBtn = el('button', 'min', '–');
  minBtn.type = 'button';
  minBtn.setAttribute('aria-label', 'Minimise GNB Edge guide');
  const expandBtn = el('button', 'min expand', '+');
  expandBtn.type = 'button';
  expandBtn.setAttribute('aria-label', 'Expand GNB Edge guide');
  const setMinimised = (value) => wrap.setAttribute('data-minimised', value ? 'true' : 'false');
  minBtn.addEventListener('click', () => setMinimised(true));
  expandBtn.addEventListener('click', () => setMinimised(false));
  // Minimised: one tidy row with the title and the + button, no art.
  const head = el('div', 'head');
  head.append(mini, expandBtn);

  if (art) {
    const artBox = el('div', 'art');
    artBox.append(buildArt(art === 'done' ? 200 : 108), minBtn);
    wrap.append(artBox);
  }
  wrap.append(head);

  const content = el('div', 'body');
  content.append(el('h1', 'title', title));

  if (Array.isArray(steps) && steps.length) {
    const list = el('ol', 'steps');
    steps.forEach((step, i) => {
      const item = el('li', 'step');
      const state = step?.state || 'todo';
      item.setAttribute('data-state', state);
      const num = el('span', 'num', state === 'done' ? '✓' : String(i + 1));
      num.setAttribute('aria-hidden', 'true');
      const text = el('span', 'step-text', step?.text);
      if (step?.sub) text.append(el('span', 'step-sub', step.sub));
      item.append(num, text);
      list.append(item);
    });
    content.append(list);
  }

  if (warning) {
    const warn = el('p', 'warn');
    const lead = typeof warning === 'string' ? '' : warning.lead;
    const rest = typeof warning === 'string' ? warning : warning.text;
    if (lead) warn.append(el('strong', null, lead));
    if (rest) warn.append(document.createTextNode(rest));
    content.append(warn);
  }

  if (body) content.append(el('p', 'text', body));

  const mine = { host, timers: [] };
  currentCard = mine;

  if (Number.isFinite(closeAfterMs) && closeAfterMs > 0) {
    let left = Math.ceil(closeAfterMs / 1000);
    const row = el('div', 'count-row');
    const secs = el('strong', null, `${left} s`);
    row.append(el('span', null, countdownLabel), secs);
    const bar = el('div', 'bar');
    const fill = el('div', 'fill');
    fill.style.setProperty('--gnb-dur', `${closeAfterMs}ms`);
    bar.append(fill);
    content.append(row, bar);
    const tick = () => {
      if (currentCard !== mine) return;
      left -= 1;
      if (left > 0) {
        secs.textContent = `${left} s`;
        mine.timers.push(setTimeout(tick, 1000));
        return;
      }
      secs.textContent = '0 s';
      if (typeof onCountdownEnd === 'function') onCountdownEnd();
    };
    mine.timers.push(setTimeout(tick, 1000));
  }

  if (Array.isArray(buttons) && buttons.length) {
    const row = el('div', 'btns');
    for (const b of buttons) {
      const btn = el('button', 'btn', b?.label);
      btn.type = 'button';
      if (b?.primary) btn.setAttribute('data-primary', 'true');
      btn.addEventListener('click', () => {
        // The card goes at once and its countdown stops: the background has
        // taken over (close, keep or cancel).
        hideGnbCard();
        if (typeof onAction === 'function') onAction(b?.action || '');
      });
      row.append(btn);
    }
    content.append(row);
  }

  wrap.append(content);
  root.append(el('style', null, CARD_CSS + '\n@keyframes gnb-card-shrink { from { width: 100%; } to { width: 0%; } }'), wrap);
  (document.body || document.documentElement).append(host);
}
