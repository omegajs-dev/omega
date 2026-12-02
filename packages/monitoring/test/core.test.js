/**
 * core tests — the policy every target inherits (#380).
 *
 * core.js is deliberately pure: no `process`, no SDK, no DOM. The first test
 * pins that (the browser bundle imports this file, where a `process.env` read
 * would be a page-breaking ReferenceError), and the rest pin the decisions —
 * off when unset, the one release format, the scrub default, and the
 * client-side bundle filter's accept/reject cases.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const core = require('../src/core.js');

const DSN = 'https://key@o1.ingest.sentry.io/1';

// A `monitoring` role section carrying these Sentry settings (#425): the knobs
// hang off the provider, so every resolveConfig fixture goes through here.
const section = (settings) => ({ providers: { sentry: settings } });

// A stack-frame event shaped the way the SDK builds one.
function eventWithFrames(...filenames) {
  return { exception: { values: [{ stacktrace: { frames: filenames.map((filename) => ({ filename })) } }] } };
}

describe('core', () => {
  test('core touches no host global — it is safe inside a page bundle', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'core.js'), 'utf8');
    expect(!/process\.env\.[A-Za-z_]/.test(source), 'no process.env read').toBeTruthy();
    expect(!/require\(['"]@sentry/.test(source), 'no SDK require').toBeTruthy();
  });

  test('no dsn = fully off, whatever the gates say', () => {
    const sections = [
      undefined,
      {},
      { providers: {} },
      { providers: { sentry: false } },          // deliberately disabled (#425)
      { providers: { sentry: {} } },
      { providers: { sentry: { dsn: '' } } },
      { providers: { sentry: { dsn: null } } },
      { enabled: true, dsn: DSN },               // the RETIRED flat shape reads as nothing
    ];
    for (const section of sections) {
      const result = core.resolveConfig(section, { isProduction: true });
      expect(result.shouldEnable, `${JSON.stringify(section)} stays off`).toBe(false);
      expect(result.reason).toMatch(/dsn/);
    }
  });

  test('a kill switch beats a perfectly good config', () => {
    const result = core.resolveConfig(section({ dsn: DSN }), { isProduction: true, killed: true, killedReason: 'test run' });
    expect(result.shouldEnable).toBe(false);
    expect(result.reason).toBe('test run');
  });

  test('a non-production run stays off unless the host allows dev', () => {
    const off = core.resolveConfig(section({ dsn: DSN }), { isProduction: false });
    expect(off.shouldEnable).toBe(false);
    expect(off.reason).toMatch(/production/);

    const on = core.resolveConfig(section({ dsn: DSN }), { isProduction: false, allowInDev: true });
    expect(on.shouldEnable).toBe(true);
    expect(on.options.environment, 'a dev-allowed run tags itself development').toBe('development');
  });

  test('the non-production reason names a force switch only when the gates carry its hint', () => {
    const bare = core.resolveConfig(section({ dsn: DSN }), { isProduction: false });
    expect(bare.reason, 'a host with no switch gets no hint').toBe('not a production run');

    const hinted = core.resolveConfig(section({ dsn: DSN }), { isProduction: false, forceHint: 'set X=true to override' });
    expect(hinted.reason).toBe('not a production run (set X=true to override)');
  });

  test('a production run resolves the init options out of the provider block (#425)', () => {
    const result = core.resolveConfig({ enabled: true, providers: { sentry: { dsn: DSN, sampleRate: 0.25 } } }, { isProduction: true });
    expect(result.shouldEnable).toBe(true);
    expect(result.reason).toBe(null);
    expect(result.options.dsn).toBe(DSN);
    expect(result.options.environment).toBe('production');
    expect(result.options.sampleRate, 'the sampling knob overrides the default').toBe(0.25);
    expect(result.options.tracesSampleRate).toBe(core.DEFAULTS.tracesSampleRate);
    expect(result.options.enabled, 'the role level never reaches Sentry.init').toBe(undefined);
    expect(result.options.providers, 'the providers block never reaches Sentry.init').toBe(undefined);
  });

  test('an explicit environment survives the gate that would have named it', () => {
    const result = core.resolveConfig(section({ dsn: DSN, environment: 'staging' }), { isProduction: true });
    expect(result.options.environment).toBe('staging');
  });

  test('the email is scrubbed by default and the uid always rides', () => {
    const scrubbed = core.normalizeUser({ uid: 'abc123', email: 'user@example.com', displayName: 'ignored' });
    expect(scrubbed, 'PII off by default: uid in, email out, nothing else').toStrictEqual({ id: 'abc123' });

    const explicit = core.normalizeUser({ uid: 'abc123', email: 'user@example.com' }, { scrubEmail: false });
    expect(explicit, 'an explicit opt-in carries the email').toStrictEqual({ id: 'abc123', email: 'user@example.com' });

    const stillScrubbed = core.normalizeUser({ uid: 'abc123', email: 'user@example.com' }, { scrubEmail: true });
    expect(stillScrubbed).toStrictEqual({ id: 'abc123' });
  });

  test('an admin-shaped user maps its id, and nothing to say means nothing to send', () => {
    expect(core.normalizeUser({ id: 'admin-1' })).toStrictEqual({ id: 'admin-1' });
    expect(core.normalizeUser(null)).toBe(null);
    expect(core.normalizeUser({})).toBe(null);
    expect(core.normalizeUser({ email: 'user@example.com' }), 'an email alone is never a reason to send a user').toBe(null);
  });

  test('the release tag is ONE format on every target: brand.id@version', () => {
    expect(core.releaseTag({ id: 'paperloom', version: '1.4.2' })).toBe('paperloom@1.4.2');
    expect(core.releaseTag({ id: 'paperloom', version: 1755648000000 })).toBe('paperloom@1755648000000');
    expect(core.releaseTag({ version: '1.4.2' }), 'no id = no release tag: a bare version is not a format any more').toBe(undefined);
    expect(core.releaseTag({ id: 'paperloom' }), 'no version = no release tag').toBe(undefined);
    expect(core.releaseTag()).toBe(undefined);
  });

  test('the bundle filter accepts an event thrown from our bundles', () => {
    const isFrameworkEvent = core.createBundleFilter();
    expect(isFrameworkEvent(eventWithFrames('https://paperloom.dev/assets/js/main.js'))).toBe(true);
    expect(isFrameworkEvent(eventWithFrames('https://paperloom.dev/assets/js/chunks/chunk-ABC.js'))).toBe(true);
    expect(isFrameworkEvent(eventWithFrames('chrome-extension://abcdef/assets/js/background.js'))).toBe(true);
  });

  test('the bundle filter rejects user-land, third-party and frameless noise', () => {
    const isFrameworkEvent = core.createBundleFilter();
    expect(isFrameworkEvent(eventWithFrames('https://paperloom.dev/some-page')), 'an inline page script is not ours').toBe(false);
    expect(isFrameworkEvent(eventWithFrames('https://cdn.thirdparty.com/widget.js')), 'a widget is not ours').toBe(false);
    expect(isFrameworkEvent(eventWithFrames('moz-extension://xyz/injected.js')), "a visitor's browser extension is not ours").toBe(false);
    expect(isFrameworkEvent({ message: 'Script error.' }), 'cross-origin noise carries no frame and never reports').toBe(false);
    expect(isFrameworkEvent({})).toBe(false);
  });

  test('one framework frame anywhere on the stack is enough', () => {
    const isFrameworkEvent = core.createBundleFilter();
    const mixed = eventWithFrames('https://cdn.thirdparty.com/widget.js', 'https://paperloom.dev/assets/js/main.js');
    expect(isFrameworkEvent(mixed)).toBe(true);
  });

  test('a host can name its own bundle URLs', () => {
    const isFrameworkEvent = core.createBundleFilter(['/dist/omega/']);
    expect(isFrameworkEvent(eventWithFrames('https://paperloom.dev/dist/omega/app.js'))).toBe(true);
    expect(isFrameworkEvent(eventWithFrames('https://paperloom.dev/assets/js/main.js')), 'the default is replaced, not merged').toBe(false);
  });
});
