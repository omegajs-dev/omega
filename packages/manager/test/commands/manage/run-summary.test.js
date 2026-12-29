// Tests for src/lib/run-summary.js — focused on the needs-interactive
// aggregate (any handler output sub-object may carry
// `needsInteractive: '<what an interactive run would do>'`), the blessed
// retry command, the count of changes and the permissions a run found missing.
// Full breakdown rendering is exercised by the manage/company integration tests.

const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');

// The machine registry is per-machine state: this file's runs write into a temp home
require('../../lib/machine-floor.js');

const { permissionNames } = require('@omega.js/config');
const { RunSummary } = require('../../../src/lib/run-summary.js');
const { runManage } = require('../../../src/manage.js');
const { ended } = require('../../lib/changes.js');
const { apiError, brandConfig, convergedResponses, forbidden, missingPermissionsSaid, stageZoneRun } = require('../../lib/edge-fixture.js');

const DNS_RECORDS = 'GET /zones/zone-1/dns_records';

/** One run of the edge service over a zone that lacks three of its DNS records, each refused by `refuse`. */
async function runThreeRefused(t, refuse) {
  const held = convergedResponses(brandConfig())[DNS_RECORDS].slice(3);
  const { root, env } = stageZoneRun(t, { responses: { [DNS_RECORDS]: held }, refuse });
  const lines = captureConsole(t, ['log', 'warn', 'error']);

  const { results } = await runManage(root, { service: 'edge', env });

  assert.deepStrictEqual(ended(results.edge), ['failed', 'failed', 'failed']);
  return missingPermissionsSaid(lines);
}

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

    assert.ok(text.includes('Skipped, needs an interactive run:'), text);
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

  test('run-summary: the retry line carries the flags, never a doubled verb', (t) => {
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

  test('run-summary: the warned breakdown names every recorded operation and its reason', (t) => {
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

  test('run-summary: a warned operation with no reason still names the operation', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'edge', {
      status: 'warned',
      warned: [{ operation: 'rulesets', reason: null }],
    });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('rulesets'));
    assert.ok(!text.includes('some operations had issues'));
  });

  test('run-summary: the error breakdown names every recorded failed operation and its reason', (t) => {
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

  test('run-summary: a service with a failed step and one that waits has both named with their reasons', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'edge', {
      status: 'error',
      failed: [{ operation: 'zone-settings', reason: 'Authentication error' }],
      warned: [{ operation: 'dns-records', reason: 'the branded link is not validated yet' }],
    });

    const text = captureSummary(t, summary);

    for (const said of ['zone-settings', 'Authentication error', 'dns-records', 'the branded link is not validated yet']) assert.ok(text.includes(said), text);
  });

  /** <count> changes of one step that ended as <status>. */
  const changes = (count, status) => Array.from({ length: count }, (_, index) => ({ operation: 'dns-records', what: `create record ${index}`, status }));

  /** The summary's line of changes for a run whose services made `lists`, or none. */
  function changesLine(t, lists) {
    const summary = new RunSummary();
    lists.forEach((list, index) => summary.add('brand-a', 'Brand A', `service-${index}`, { status: 'success', changes: list }));
    return stripVTControlCharacters(captureSummary(t, summary)).match(/Changes: .*/)?.[0].trimEnd();
  }

  test('run-summary: the changes of every service are added up by how they ended, and an ending with none is left out', (t) => {
    const first = [...changes(9, 'made'), ...changes(1, 'failed')];
    const second = [...changes(3, 'made'), ...changes(1, 'waiting'), ...changes(1, 'failed')];

    assert.strictEqual(changesLine(t, [first, second]), 'Changes: 12 made, 1 waiting, 2 failed');
    assert.strictEqual(changesLine(t, [changes(12, 'planned')]), 'Changes: 12 planned');
  });

  test('run-summary: a run that changed nothing has no line of changes', (t) => {
    assert.strictEqual(changesLine(t, [[], undefined]), undefined);
  });

  test('run-summary: an error with no failed[] still renders the generic service line', (t) => {
    const summary = new RunSummary();
    summary.add('brand-a', 'Brand A', 'edge', {
      status: 'error',
      error: 'the zone request was refused',
    });

    const text = captureSummary(t, summary);

    assert.ok(text.includes('edge: the zone request was refused'));
  });

  // ─── Permissions that are missing ────────────────────────────────────────────
  test('run-summary: a permission three refused writes lacked is listed once, then every permission the key needs', async (t) => {
    const missing = await runThreeRefused(t, forbidden);

    const [lines, needed] = missing.split('CLOUDFLARE_TOKEN needs in all: ');
    assert.strictEqual(lines.split('CLOUDFLARE_TOKEN is missing the permission "Zone > DNS > Edit"').length - 1, 1, missing);
    assert.deepStrictEqual(permissionNames('CLOUDFLARE_TOKEN').filter((name) => !needed?.includes(name)), [], missing);
  });

  test('run-summary: three writes refused for a reason that is no missing permission leave that part out', async (t) => {
    const missing = await runThreeRefused(t, () => { throw apiError([{ code: 1015, message: 'Not allowed on this plan' }], 403); });

    assert.strictEqual(missing, '');
  });
});
