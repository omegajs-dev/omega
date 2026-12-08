// Tests for src/lib/run-summary.js — focused on the needs-interactive
// aggregate (#32: any handler output sub-object may carry
// `needsInteractive: '<what an interactive run would do>'`) and the blessed
// retry command. Full breakdown rendering is exercised by the manage/company
// integration tests.

const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');
const { RunSummary } = require('../src/lib/run-summary.js');

/** Print the summary with the case's console.log captured; returns the joined text. */
function captureSummary(t, summary) {
  const lines = captureConsole(t);
  summary.printSummary();
  return lines.join('\n');
}

describe('run-summary', () => {
  test('run-summary: needsInteractive markers aggregate into the ⚑ section with the blessed command', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'firebase', {
      status: 'warned',
      output: {
        cloudMessaging: {
          note: 'no VAPID key pair in state (needs an interactive run)',
          needsInteractive: 'paste the VAPID key pair from the Cloud Messaging settings',
        },
        authentication: { needsInteractive: 'confirm the OAuth client origins + redirect URIs' },
        hosting: { domains: 2 }, // no marker — never listed
      },
    });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('Skipped — needs an interactive run:'));
    assert.ok(text.includes('firebase/cloudMessaging'));
    assert.ok(text.includes('paste the VAPID key pair'));
    assert.ok(text.includes('firebase/authentication'));
    assert.ok(!text.includes('firebase/hosting'));
    assert.ok(text.includes('npm run manage -- --service=firebase'));
    assert.ok(!text.includes('Brand A ·')); // single brand → no prefix noise
  });

  test('run-summary: no markers → no ⚑ section', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'firebase', {
      status: 'success',
      output: { hosting: { domains: 2 } },
    });

    const text = captureSummary(t, summary);

    assert.ok(!text.includes('needs an interactive run'));
  });

  test('run-summary: multi-brand aggregate prefixes the brand name', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'firebase', {
      status: 'warned',
      output: { cloudMessaging: { needsInteractive: 'paste the VAPID key pair' } },
    });
    summary.add('brand-b', 'Brand B', 'firebase', { status: 'success', output: {} });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('Brand A · '));
  });

  test('run-summary: the retry line carries the flags, never a doubled verb (#229)', (t) => {
    t.mock.property(process, 'argv', ['node', 'cli-run.js', 'manage', '--service=payment']);

    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'payment', { status: 'error', error: 'boom' });
    const text = captureSummary(t, summary);

    assert.ok(text.includes('npm run manage -- --service=payment'), 'the script already IS the verb');
    assert.ok(!text.includes('manage -- manage'), 'a copy-pasted retry must not run `omega manage manage`');
  });

  test('run-summary: retry command is the blessed npm run manage form, never npx', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'update', { status: 'error', error: 'boom' });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('npm run manage'));
    assert.ok(!text.includes('npx omega-manager'));
  });

  test('run-summary: the warned breakdown names every recorded operation and its reason (#643)', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'search', {
      status: 'warned',
      warned: [
        { operation: 'property', reason: 'no Cloudflare zone yet' },
        { operation: 'gaLink', reason: 'link the property in the Analytics console' },
      ],
    });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('property'));
    assert.ok(text.includes('no Cloudflare zone yet'));
    assert.ok(text.includes('gaLink'));
    assert.ok(text.includes('link the property in the Analytics console'));
    assert.ok(!text.includes('some operations had issues'));
  });

  test('run-summary: a warned operation with no reason still names the operation (#643)', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'edge', {
      status: 'warned',
      warned: [{ operation: 'rulesets', reason: null }],
    });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('rulesets'));
    assert.ok(!text.includes('some operations had issues'));
  });

  test('run-summary: the error breakdown names every recorded failed operation and its reason (#643)', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'edge', {
      status: 'error',
      failed: [
        { operation: 'x', reason: 'kaput' },
        { operation: 'zzop', reason: null },
      ],
    });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('x'));
    assert.ok(text.includes('kaput'));
    assert.ok(text.includes('zzop'));
  });

  test('run-summary: an error with no failed[] still renders the generic service line (#643)', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'edge', {
      status: 'error',
      error: 'the zone request was refused',
    });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('edge: the zone request was refused'));
  });
});
