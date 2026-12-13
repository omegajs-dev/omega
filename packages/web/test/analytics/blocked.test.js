/**
 * Every analytics call in web core is GUARDED and CANONICAL.
 *
 * An ad blocker keeps `gtag`, `fbq` and `ttq` from ever being defined, and the
 * counting runs BEFORE the work, so a bare call would throw and take the
 * customer's action with it. The refund form stands in for every call site: it
 * refunds with all three absent. The census keeps `core/js` free of any bare
 * provider call or provider name.
 *
 * The harness drives the REAL file through esbuild, and the REAL catalog,
 * adapters and transport, which decide who hears an event.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const { User } = require('../../dist/vendor/account/index.js');

const { WEB, CORE_DIR, THEMES_DIR } = require('../lib/web-target.js');
const CORE_JS = path.join(CORE_DIR, 'js');
const REFUND_ENTRY = path.join(CORE_JS, 'pages', 'dashboard', 'account', 'sections', 'refund.js');

// The client's analytics module stays the REAL one: the catalog is what decides
// which provider hears an event, so stubbing it would prove nothing.
const STUBS = {
  // A stand-in, as lib/client-stubs.js's FormManager is: the real build's `module.exports =`
  // tail clobbers a bundle's own exports. It keeps the ONE thing this suite needs,
  // the submit handler the page registers, so a test can press the button.
  '@omega.js/client/modules/form-manager.js': `
    export class FormManager {
      constructor() { this.handlers = {}; this.successes = []; globalThis.__omegaForms.push(this); }
      on(event, handler) { this.handlers[event] = handler; }
      showSuccess(message) { this.successes.push(message); }
    }
  `,
};

/** The file with its comments blanked, line structure intact. */
/**
 * Blank out TEMPLATE comments (HTML, Liquid, and a YAML frontmatter `#` line)
 * while keeping the line count, so a static scan reads code only.
 * @param {string} source
 * @returns {string}
 */
function templateCodeOnly(source) {
  const blank = (match) => match.replace(/[^\n]/g, ' ');
  return source
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, blank)
    .replace(/^\s*#.*$/gm, blank);
}

function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, (match, before) => before + ' '.repeat(match.length - before.length));
}

/** A cancelled subscription — the state the refund form is offered for. */
function refundableAccount() {
  return new User({
    subscription: {
      product: { id: 'premium', name: 'Premium' },
      status: 'cancelled',
      payment: { frequency: 'monthly', price: 10, provider: 'stripe' },
    },
  }, { uid: 'u1' });
}

/**
 * Drive the REAL init() over a document built from ids, with the page's
 * analytics globals either present or blocked.
 *
 * `analyticsBlocked` is what an ad blocker leaves behind: the snippets never
 * run, so the names are simply not there.
 */
async function wireRefund({ analyticsBlocked }) {
  const requests = [];
  const tracked = [];
  const elements = new Map();

  const makeEl = (id) => ({
    id,
    innerHTML: '',
    classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
    addEventListener() {},
    querySelector: () => null,
  });

  for (const id of ['refund-form', 'refund-reasons-container', 'refund-eligible', 'refund-ineligible']) {
    elements.set(id, makeEl(id));
  }

  globalThis.document = {
    getElementById: (id) => elements.get(id) || null,
    // The reason the customer picked before pressing the button.
    querySelector: (selector) => (selector.includes('refund_reason') ? { value: 'Too expensive' } : null),
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  globalThis.window = {
    location: { pathname: '/dashboard/account', search: '', hash: '#refund' },
    history: { replaceState: () => {} },
  };
  globalThis.__omegaForms = [];
  const omega = {
    config: { analytics: { providers: {} } },
    bindings: { update: () => {} },
    utilities: { showNotification: () => {}, escapeHTML: (value) => value },
    // The visitor consented to everything — a denied category is its own suite
    // (consent/gating.test.js); this one is about blocked GLOBALS.
    storage: {
      get: (key, fallback) => (key === 'trackingConsent'
        ? { analytics: true, marketing: true, region: 'opt-out', version: 1 }
        : fallback),
      set: () => {},
    },
    request: async (route, options) => {
      requests.push({ route, options });
      return { refund: { amount: 10, currency: 'usd', full: true } };
    },
  };

  for (const name of ['gtag', 'fbq', 'ttq']) {
    delete globalThis[name];
  }
  if (!analyticsBlocked) {
    globalThis.gtag = (...args) => tracked.push(['gtag', ...args]);
    globalThis.fbq = (...args) => tracked.push(['fbq', ...args]);
    globalThis.ttq = { track: (...args) => tracked.push(['ttq', ...args]) };
  }

  const refund = await loadModule(REFUND_ENTRY, { omega }, { stubs: STUBS });

  await refund.init();
  await refund.loadData(refundableAccount());

  const [form] = globalThis.__omegaForms;

  /** Press "Request refund" the way FormManager does. */
  const submit = () => form.handlers.submit({ data: { feedback: '' } });

  return { requests, tracked, form, submit };
}

describe('analytics-blocked', () => {
  test('a blocked analytics global never stops the refund', async () => {
    // The repro: `gtag` is not a function that fails, it is a name that does not
    // exist. trackRefund() runs first, so the throw meant the customer's refund
    // request was never sent at all.
    const { requests, form, submit } = await wireRefund({ analyticsBlocked: true });

    // The submit handler survives the blocked scripts
    await submit();

    assert.deepStrictEqual(requests.map((request) => request.route), ['/omega/payments/refund'], 'the refund route is called with the analytics scripts blocked');
    assert.strictEqual(requests[0].options.body.confirmed, true, 'and carries the confirmation the backend expects');
    assert.strictEqual(requests[0].options.body.reason, 'Too expensive', 'with the reason the customer picked');
    assert.strictEqual(form.successes.length, 1, 'and the customer is told it went through');
  });

  test('with the scripts present, every provider the CATALOG maps is counted', async () => {
    // The guard must not become a silent opt-out: an unblocked page still counts
    // the refund action. WHO hears it is the catalog's call, and
    // `user_refund_request` is a GA4-only action bucket by ruling: an ad platform
    // has nothing to do with a support click.
    const { tracked, submit } = await wireRefund({ analyticsBlocked: false });

    await submit();

    assert.deepStrictEqual(tracked.map(([provider]) => provider), ['gtag'], 'the mapped provider counted the refund');
    assert.deepStrictEqual(tracked[0], ['gtag', 'event', 'user_refund_request', { action: 'submit' }], 'gtag is called exactly as before');
  });

  test('a half-blocked page counts what it can and still refunds', async () => {
    // Blockers are per-provider: one list blocks Meta and leaves Google alone.
    // Each provider is checked on its own inside the transport, which a single
    // try/catch around all three would not do.
    const { tracked, requests, submit } = await wireRefund({ analyticsBlocked: false });

    delete globalThis.fbq;
    globalThis.ttq = {};

    await submit();

    assert.deepStrictEqual(tracked.map(([provider]) => provider), ['gtag'], 'the provider that loaded still counts');
    assert.deepStrictEqual(requests.map((request) => request.route), ['/omega/payments/refund'], 'and the refund went through');
  });

  test('no call site names a provider', () => {
    // A call site that knows a provider's name can drift from the catalog (a
    // `track` where the platform defines no such event, a payload in the wrong
    // dialect). Every page makes the ONE canonical call, and this keeps a new one
    // from reaching past it.
    const RETIRED = /\btrack(Google|Meta|TikTok)\b|\bidentifyTikTok\b/;

    const offenders = [];

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.m?js$/.test(entry.name)) {
          continue;
        }

        // Comments blanked, line structure intact: a retired name MENTIONED in
        // prose (the facade's own header says what it replaced) is documentation,
        // not a call.
        codeOnly(fs.readFileSync(full, 'utf8')).split('\n').forEach((line, index) => {
          if (RETIRED.test(line)) {
            offenders.push(`${path.relative(WEB, full)}:${index + 1}: ${line.trim()}`);
          }
        });
      }
    };

    walk(CORE_JS);
    walk(THEMES_DIR);

    assert.deepStrictEqual(offenders, [], `fire the canonical event instead: event('<catalog name>', params) from __main_assets__/js/libs/analytics.js:\n${offenders.join('\n')}`);
  });

  test('no file in core/js or the theme layer calls a provider global bare', async () => {
    // Static by design: one guarded helper is only the SSOT while nothing walks
    // around it, and the shape regrows one new page module at a time.
    const BARE_CALL = /\bgtag\(|\bfbq\(|\bttq\./;

    // The two files that may name the globals: libs/analytics.js hosts the
    // facade, whose `typeof`-guarded IDENTITY calls are settings with no catalog
    // entry, and analytics-loader.js DEFINES the globals, calling each queue
    // through `window.`, which cannot throw a ReferenceError the way a bare name can.
    const ALLOWED = new Set([
      path.join(CORE_JS, 'libs', 'analytics.js'),
      path.join(CORE_JS, 'core', 'analytics-loader.js'),
    ]);

    const offenders = [];

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!/\.m?js$/.test(entry.name) || ALLOWED.has(full)) {
          continue;
        }

        const lines = fs.readFileSync(full, 'utf8').split('\n');

        lines.forEach((line, index) => {
          if (BARE_CALL.test(line)) {
            offenders.push(`${path.relative(WEB, full)}:${index + 1}: ${line.trim()}`);
          }
        });
      }
    };

    // Theme section behaviors are call sites too: the newsletter band proved it
    // (a blocked provider turned a successful subscribe into an error alert).
    walk(CORE_JS);
    walk(THEMES_DIR);

    assert.deepStrictEqual(offenders, [], `fire the canonical event instead, event('<catalog name>', params) from __main_assets__/js/libs/analytics.js, so a blocked provider cannot take the action with it:\n${offenders.join('\n')}`);
  });

  test('no TEMPLATE names a provider global either: no stubs, no inline pixels', () => {
    // The guarded transport reads a missing global as a silent skip, so a stub
    // only makes a pixel that never loaded look present, and an inline snippet
    // in the chrome makes the cookie banner decorative. The template surfaces
    // stay clear of all three names.
    const NAMES = /\bgtag\b|\bfbq\b|\bttq\b/;
    const TEMPLATE_EXT = /\.(html|md|liquid|json|json5|xml|txt)$/;
    const offenders = [];

    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'bootstrap') continue;
          walk(full);
          continue;
        }
        if (!TEMPLATE_EXT.test(entry.name)) continue;

        // Comments BLANKED, line structure intact (the codeOnly idiom above,
        // for template comment syntax): a name explained in an HTML or Liquid
        // comment is documentation, not a snippet.
        templateCodeOnly(fs.readFileSync(full, 'utf8')).split('\n').forEach((line, index) => {
          if (NAMES.test(line)) offenders.push(`${path.relative(WEB, full)}:${index + 1}: ${line.trim()}`);
        });
      }
    };

    for (const surface of ['core', 'defaults', 'themes', 'scaffold']) walk(path.join(WEB, surface));

    assert.deepStrictEqual(offenders, [], `a provider global has no home in a template: the loader installs it after consent, and the transport guards every call:\n${offenders.join('\n')}`);
  });
});
