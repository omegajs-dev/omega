/**
 * href scheme-validation test — an email link may only carry a browsable scheme.
 *
 * escapeHtml() cannot make an href safe: `javascript:alert(1)` survives escaping
 * intact, and third-party or AI-authored URLs (a dispute alert's stripeUrl, a
 * newsletter source's url, an AI-written CTA) land in exactly that position. safeUrl()
 * allows http/https/mailto, drops everything else, and escapes what it keeps.
 *
 * Plain-node unit test (no emulator, no network).
 */
const { safeUrl } = require('../../../dist/omega/libraries/email/constants.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

// The integration check proves the validation actually reaches the rendered SendGrid
// payload — a unit test on safeUrl alone would still pass if a template interpolated
// a raw url again.
function transactionalBuild(settings) {
  process.env.UNSUBSCRIBE_HMAC_KEY = process.env.UNSUBSCRIBE_HMAC_KEY || 'test-key';

  const Transactional = require('../../../dist/omega/libraries/email/transactional/index.js');
  const omega = {
    config: {
      brand: { id: 'testbrand', name: 'Test Brand', url: 'https://test.dev', contact: { email: 'hello@test.dev' }, images: {} },
      // The account's unsubscribe group ids — every send resolves one from config
      marketing: { campaigns: { providers: { sendgrid: { groups: { orders: 900001, hello: 900002, account: 900003, marketing: 900004, security: 900005, newsletter: 900006, internal: 900007 } } } } },
    },
    project: { websiteUrl: 'https://test.dev' },
    firebase: { admin: {} },
  };
  const ctx = { omega, log: () => {}, error: () => {} };

  return new Transactional(ctx).build({
    to: 'user@test.dev',
    template: 'card',
    ...settings,
  }).then((email) => email.content[0].value);
}

describe('Email href scheme validation (safeUrl)', () => {
  // ---------- Dropped schemes ----------
  test('javascript: is dropped', () => {
    assert.strictEqual(safeUrl('javascript:alert(1)'), '');
    assert.strictEqual(safeUrl('JavaScript:alert(1)'), '');
    assert.strictEqual(safeUrl('  javascript:alert(1)'), '');
  });

  test('obfuscated javascript: is dropped too', () => {
    // Clients ignore control characters and whitespace inside the scheme, so these
    // are live javascript: URLs in a real inbox.
    assert.strictEqual(safeUrl('java\tscript:alert(1)'), '');
    assert.strictEqual(safeUrl('java\nscript:alert(1)'), '');
    assert.strictEqual(safeUrl('jav\0ascript:alert(1)'), '');
  });

  test('zero-width and format characters cannot walk a scheme past the check', () => {
    // These render as plain "javascript:" in a mail client: the invisible
    // character is ignored, so the URL is live.
    assert.strictEqual(safeUrl('java\u200Bscript:alert(1)'), '', 'ZWSP walked past');
    assert.strictEqual(safeUrl('java\u200Cscript:alert(1)'), '', 'ZWNJ walked past');
    assert.strictEqual(safeUrl('java\u200Dscript:alert(1)'), '', 'ZWJ walked past');
    assert.strictEqual(safeUrl('java\u2060script:alert(1)'), '', 'word joiner walked past');
    assert.strictEqual(safeUrl('java\uFEFFscript:alert(1)'), '', 'BOM walked past');
    assert.strictEqual(safeUrl('java\u00ADscript:alert(1)'), '', 'soft hyphen walked past');
    assert.strictEqual(safeUrl('\u200Bjavascript:alert(1)'), '', 'leading ZWSP walked past');
  });

  test('the other script-bearing schemes are dropped', () => {
    assert.strictEqual(safeUrl('data:text/html;base64,PHNjcmlwdD4='), '');
    assert.strictEqual(safeUrl('vbscript:msgbox(1)'), '');
    assert.strictEqual(safeUrl('file:///etc/passwd'), '');
  });

  // ---------- Allowed schemes ----------
  test('http, https and mailto survive', () => {
    assert.strictEqual(safeUrl('https://example.com/page'), 'https://example.com/page');
    assert.strictEqual(safeUrl('http://example.com/page'), 'http://example.com/page');
    assert.strictEqual(safeUrl('mailto:hello@example.com'), 'mailto:hello@example.com');
  });

  test('relative and anchor URLs survive — they cannot carry script', () => {
    assert.strictEqual(safeUrl('/pricing'), '/pricing');
    assert.strictEqual(safeUrl('#billing'), '#billing');
  });

  test('a kept URL is still escaped for the attribute it lands in', () => {
    // Attribute-breakout is the other half of the hole: a quote in the URL would
    // otherwise close the href and start an onerror.
    assert.strictEqual(safeUrl('https://example.com/?a=1&b=2'), 'https://example.com/?a=1&amp;b=2');
    assert.strictEqual(safeUrl('https://example.com/" onmouseover="steal()'), 'https://example.com/&quot; onmouseover=&quot;steal()');
  });

  test('empty values return empty rather than "undefined"', () => {
    assert.strictEqual(safeUrl(null), '');
    assert.strictEqual(safeUrl(undefined), '');
    assert.strictEqual(safeUrl(''), '');
  });

  // ---------- Integration: the validation survives the whole transactional build ----------
  test('built email: a javascript: CTA never reaches the SendGrid payload', async () => {
    const html = await transactionalBuild({
      subject: 'CTA probe',
      data: {
        content: {
          title: 'Hi',
          message: 'Hello there',
          button: { text: 'Click me', url: 'javascript:alert(1)' },
        },
      },
    });

    assert.ok(!/javascript:/i.test(html), `javascript: href reached the payload: ${html}`);
  });

  test('built email: a legitimate CTA still renders its link', async () => {
    const html = await transactionalBuild({
      subject: 'CTA control',
      data: {
        content: {
          title: 'Hi',
          message: 'Hello there',
          button: { text: 'Click me', url: 'https://test.dev/pricing' },
        },
      },
    });

    assert.ok(html.includes('https://test.dev/pricing'), `legitimate CTA link was lost: ${html}`);
  });
});
