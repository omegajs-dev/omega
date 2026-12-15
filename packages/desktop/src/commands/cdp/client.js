// Shared CDP plumbing for the `omega cdp` toolkit. Talks to the RUNNING dev
// app's DevTools endpoint (`OMEGA_CDP_PORT=9222 npm start`, or
// `npx omega cdp relaunch`).
//
// Desktop apps are MULTI-TARGET, one debuggable page per webContents, so every
// helper takes a URL-substring matcher instead of a "selected page".
// The toolkit reference: docs/desktop/cdp-debugging.md.

const { whileLive } = require('@omega.js/devkit/cdp-live');
const { evaluateHeld } = require('@omega.js/devkit/test/page-call');

// The main window's view path — @omega.js/desktop's templating convention, so it holds for
// every consumer. Subcommands that need "the app's main renderer" (status,
// theme, capture geometry) default to this matcher.
const MAIN_VIEW = '/views/main/';

function port({ env = process.env } = {}) {
  return Number(env.OMEGA_CDP_PORT || 9222);
}

// True while the app answers on its debug port.
async function portUp({ env } = {}) {
  const response = await fetch(`http://127.0.0.1:${port({ env })}/json/version`).catch(() => null);
  return Boolean(response && response.ok);
}

// List the app's debuggable pages (type === 'page' targets only).
async function targets({ env } = {}) {
  const at = port({ env });
  const response = await fetch(`http://127.0.0.1:${at}/json`).catch(() => null);
  if (!response || !response.ok) {
    throw new Error(`No CDP endpoint on port ${at}: is the app running? (OMEGA_CDP_PORT=${at} npm start, or npx omega cdp relaunch)`);
  }
  const list = await response.json();
  return list.filter((t) => t.type === 'page');
}

// Pure matcher — pick the first page target whose URL contains `matcher`.
// (Build-layer tested; keep it free of IO.)
function pickTarget(pages, matcher) {
  if (!matcher) {
    return null;
  }
  return pages.find((t) => t.type === 'page' && (t.url || '').includes(matcher)) || null;
}

async function requireTarget(matcher, { env } = {}) {
  const pages = await targets({ env });
  const target = pickTarget(pages, matcher);
  if (!target) {
    throw new Error(`No target matching "${matcher}". Targets:\n${pages.map((t) => `  ${t.url}`).join('\n')}`);
  }
  return target;
}

// Open a CDP WebSocket to a target. `send(method, params)` resolves with the
// reply; `on(method, fn)` / `off(method, fn)` subscribe to its events (the
// messages with no id); `close()` drops the socket and rejects what is pending,
// and a send after it.
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('WebSocket connection failed'));
  });

  let nextId = 1;
  let closed = false;
  const pending = new Map();
  const listeners = new Map();
  ws.onmessage = (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id === undefined) {
      for (const fn of [...(listeners.get(msg.method) || [])]) {
        fn(msg.params);
      }
      return;
    }
    const entry = pending.get(msg.id);
    if (entry) {
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    }
  };

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (closed) {
      reject(new Error(`CDP connection closed: ${method}`));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP timeout: ${method}`));
    }, 15000);
    pending.set(id, { method, resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const on = (method, fn) => {
    if (!listeners.has(method)) {
      listeners.set(method, new Set());
    }
    listeners.get(method).add(fn);
  };

  const off = (method, fn) => {
    listeners.get(method)?.delete(fn);
  };

  const close = () => {
    closed = true;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`CDP connection closed: ${entry.method}`));
    }
    pending.clear();
    ws.close();
  };

  return { send, on, off, close };
}

// Evaluate a JS expression in the matched target; returns the JSON value, a promise
// held by its debugger handle until its value arrives. Throws (with the exception
// text) when the expression throws, and at once when the target crashes: a crashed
// target sends only `Inspector.targetCrashed`, never the reply or the release's.
async function evaluate(matcher, expression, { env } = {}) {
  const target = await requireTarget(matcher, { env });
  const session = await connect(target);
  const send = async (method, params) => {
    const msg = await session.send(method, params);
    if (msg.error) {
      throw new Error(`${method} failed in ${target.url}: ${msg.error.message}`);
    }
    return msg.result;
  };
  try {
    const reply = await whileLive(session, evaluateHeld(send, {
      expression,
      returnByValue: true,
      userGesture: true,
    }), () => new Error(`Target crashed while evaluating in ${target.url}`));
    if (reply.exceptionDetails) {
      throw new Error(`Expression threw in ${target.url}: ${JSON.stringify(reply.exceptionDetails.exception?.description || reply.exceptionDetails)}`);
    }
    return reply.result.value;
  } finally {
    session.close();
  }
}

// Per-renderer screenshot (that webContents' own pixels — NOT the composited
// window; use `mgr cdp capture` for what the user actually sees).
async function screenshot(matcher, outPath, { env } = {}) {
  const fs = require('fs');
  const target = await requireTarget(matcher, { env });
  const { send, close } = await connect(target);
  try {
    await send('Page.enable');
    const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    if (!shot.result?.data) {
      throw new Error(`captureScreenshot failed: ${JSON.stringify(shot.error || shot)}`);
    }
    fs.writeFileSync(outPath, Buffer.from(shot.result.data, 'base64'));
    return outPath;
  } finally {
    close();
  }
}

// ── Pure config resolvers (build-layer tested) ─────────────────────────────

// Process names the app may run under: 'Electron' in dev (the node_modules
// binary), the productName when packaged.
function appNames(config) {
  const names = ['Electron'];
  if (config?.app?.productName) {
    names.push(config.app.productName);
  }
  return names;
}

// The boot-complete signal for `mgr cdp relaunch` — a URL substring that must
// match a CDP page target. Default: the main window's document. Consumers
// whose boot finishes later than first paint override via config
// `cdp.readySignal` (e.g. an overlay view created last in the boot sequence).
function readyMatcher(config) {
  return config?.cdp?.readySignal || MAIN_VIEW;
}

module.exports = { MAIN_VIEW, port, portUp, targets, pickTarget, requireTarget, connect, evaluate, screenshot, appNames, readyMatcher };
