import { describe, it, expect, beforeEach, vi } from 'vitest';

function makeNode(tag) {
  const node = {
    tag,
    children: [],
    attrs: {},
    handlers: {},
    style: { setProperty: (k, v) => (node.style[k] = v) },
    className: '',
    textContent: '',
    type: '',
    append(...kids) {
      for (const kid of kids) {
        kid.parent = node;
        node.children.push(kid);
      }
    },
    setAttribute(k, v) {
      node.attrs[k] = String(v);
    },
    getAttribute(k) {
      return node.attrs[k];
    },
    addEventListener(type, fn) {
      (node.handlers[type] = node.handlers[type] || []).push(fn);
    },
    click() {
      (node.handlers.click || []).forEach((fn) => fn());
    },
    remove() {
      node.removed = true;
      if (node.parent) {
        node.parent.children = node.parent.children.filter((c) => c !== node);
      }
    },
    attachShadow(opts) {
      node.shadowMode = opts.mode;
      node.shadow = makeNode('#shadow');
      return node.shadow;
    },
  };
  return node;
}

function find(node, cls) {
  if (String(node.className).split(' ').includes(cls)) return node;
  for (const child of node.children) {
    const hit = find(child, cls);
    if (hit) return hit;
  }
  return null;
}

function findAll(node, cls, out = []) {
  if (node.className === cls) out.push(node);
  for (const child of node.children) findAll(child, cls, out);
  return out;
}

function text(node) {
  return [node.textContent || '', ...node.children.map(text)].join(' ');
}

let body;
let mod;

async function load() {
  vi.resetModules();
  body = makeNode('body');
  vi.stubGlobal('document', {
    body,
    documentElement: makeNode('html'),
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: (t) => ({ tag: '#text', textContent: t, children: [] }),
  });
  mod = await import('../gnbBanner.js');
}

describe('showGnbCard', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await load();
  });

  it('renders title, steps and warning as text in a closed shadow root', () => {
    mod.showGnbCard({
      title: 'Sign in to WheelsEye',
      steps: [
        { text: 'WheelsEye opened', state: 'done' },
        { text: 'Sign in on this page', sub: 'Use the account you want to add.', state: 'now' },
        { text: 'We connect it and close this tab', state: 'todo' },
      ],
      warning: { lead: "Don't press Sign out in WheelsEye.", text: ' It can disconnect.' },
    });
    const host = body.children.find((c) => c.id === 'gnb-edge-card');
    expect(host.shadowMode).toBe('closed');
    const card = find(host.shadow, 'wrap');
    expect(text(card)).toContain('Sign in to WheelsEye');
    expect(text(card)).toContain('Use the account you want to add.');
    expect(text(card)).toContain("Don't press Sign out in WheelsEye.");
    expect(find(card, 'art')).toBeTruthy();
    expect(findAll(card, 'step').map((s) => s.getAttribute('data-state'))).toEqual([
      'done',
      'now',
      'todo',
    ]);
  });

  it('sends the button action, never a token', () => {
    const onAction = vi.fn();
    mod.showGnbCard({
      title: 'WheelsEye is connected',
      art: 'done',
      buttons: [
        { label: 'Back to GNB', action: 'close', primary: true },
        { label: 'Keep open', action: 'keep' },
      ],
      onAction,
    });
    const host = body.children.find((c) => c.id === 'gnb-edge-card');
    const [back, keep] = findAll(host.shadow, 'btn');
    expect(back.getAttribute('data-primary')).toBe('true');
    back.click();
    keep.click();
    expect(onAction.mock.calls.map(([a]) => a)).toEqual(['close', 'keep']);
  });

  it('can be minimised to one tidy row and expanded again', () => {
    mod.showGnbCard({ title: 'Sign in to iALERT' });
    const host = body.children.find((c) => c.id === 'gnb-edge-card');
    const wrap = find(host.shadow, 'wrap');
    const min = find(host.shadow, 'min');
    const expand = find(host.shadow, 'expand');
    expect(find(host.shadow, 'head')).toBeTruthy();
    expect(wrap.getAttribute('data-minimised')).toBeUndefined();
    min.click();
    expect(wrap.getAttribute('data-minimised')).toBe('true');
    expand.click();
    expect(wrap.getAttribute('data-minimised')).toBe('false');
  });

  it('hides the card at once on a button and stops the countdown', () => {
    const onAction = vi.fn();
    const onCountdownEnd = vi.fn();
    mod.showGnbCard({
      title: 'WheelsEye is connected',
      closeAfterMs: 5000,
      buttons: [{ label: 'Keep open', action: 'keep' }],
      onAction,
      onCountdownEnd,
    });
    const host = body.children.find((c) => c.id === 'gnb-edge-card');
    find(host.shadow, 'btn').click();
    expect(onAction).toHaveBeenCalledWith('keep');
    expect(body.children.filter((c) => c.id === 'gnb-edge-card')).toHaveLength(0);
    vi.advanceTimersByTime(10000);
    expect(onCountdownEnd).not.toHaveBeenCalled();
  });

  it('leaves the bar to CSS so reduced motion can switch it off', () => {
    mod.showGnbCard({ title: 'Connected', closeAfterMs: 5000 });
    const host = body.children.find((c) => c.id === 'gnb-edge-card');
    const fill = find(host.shadow, 'fill');
    expect(fill.style.animation).toBeUndefined();
    expect(fill.style['--gnb-dur']).toBe('5000ms');
  });

  it('counts down and then asks the background to close', () => {
    const onCountdownEnd = vi.fn();
    mod.showGnbCard({ title: 'Connected', closeAfterMs: 3000, onCountdownEnd });
    const host = body.children.find((c) => c.id === 'gnb-edge-card');
    const secs = find(host.shadow, 'count-row').children[1];
    expect(secs.textContent).toBe('3 s');
    vi.advanceTimersByTime(1000);
    expect(secs.textContent).toBe('2 s');
    vi.advanceTimersByTime(2000);
    expect(onCountdownEnd).toHaveBeenCalledTimes(1);
  });

  it('replaces the banner and the previous card', () => {
    mod.showGnbBanner({ tone: 'ok', title: 'old banner' });
    mod.showGnbCard({ title: 'new card' });
    expect(body.children.filter((c) => c.id === 'gnb-edge-banner')).toHaveLength(0);
    expect(body.children.filter((c) => c.id === 'gnb-edge-card')).toHaveLength(1);
    mod.hideGnbCard();
    expect(body.children.filter((c) => c.id === 'gnb-edge-card')).toHaveLength(0);
  });
});
