/**
 * Pipeline command tests — the assertion engine (evaluatePipeline) and the
 * run-record discovery, both pure/local. The live spawn path is exercised
 * on demand against the playground (`omega-manager pipeline`), never here.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { evaluatePipeline, findRunRecord, resolveVerifyTargets, buildChildArgs, CORE_SERVICES, deployLeg } = require('../src/commands/pipeline.js');
const { runVerifyLegs } = require('../src/lib/verify-live.js');
const { TARGET_TYPE_ROWS } = require('@omega.js/config/target-types');

/** Full-run record where every core service is green. */
function greenRecord(extra = []) {
  return {
    timestamp: 'fixture',
    brandId: 'fixture-brand',
    services: [
      ...CORE_SERVICES.map((service) => ({ service, status: 'success', output: null, error: null })),
      ...extra,
    ],
  };
}

describe('pipeline', () => {
  test('pipeline: all-green full run passes', () => {
    const verdict = evaluatePipeline(greenRecord());
    expect(verdict.pass).toBe(true);
    expect(verdict.failures).toStrictEqual([]);
  });

  test('pipeline: any service error fails, naming the service and error', () => {
    const record = greenRecord([{ service: 'campaigns', status: 'error', output: null, error: 'SendGrid API error (429): Too Many Requests' }]);
    const verdict = evaluatePipeline(record);
    expect(verdict.pass).toBe(false);
    expect(verdict.failures[0]).toMatch(/campaigns: error — SendGrid API error \(429\)/);
  });

  test('pipeline: core service skipped = seed missing = fail; non-core skip is listed, not failed', () => {
    const record = greenRecord([{ service: 'advertising', status: 'skipped', output: null, error: null, reason: 'no advertising.providers.adsense.client configured' }]);
    record.services.find((s) => s.service === 'edge').status = 'skipped';
    record.services.find((s) => s.service === 'edge').reason = 'missing CLOUDFLARE_TOKEN — add to the brand .env';

    const verdict = evaluatePipeline(record);
    expect(verdict.pass).toBe(false);
    expect(verdict.failures[0]).toMatch(/edge: CORE service skipped — missing CLOUDFLARE_TOKEN/);
    expect(verdict.skips.length).toBe(1);
    expect(verdict.skips[0]).toMatch(/advertising — no advertising\.providers\.adsense\.client/);
  });

  test('pipeline: full run missing a core service fails; --service scoping waives presence', () => {
    const record = { services: [{ service: 'repo', status: 'success', output: null, error: null }] };

    const full = evaluatePipeline(record);
    expect(full.pass).toBe(false);
    expect(full.failures.some((f) => /cloud: CORE service missing/.test(f))).toBeTruthy();

    const scoped = evaluatePipeline(record, { scoped: true });
    expect(scoped.pass).toBe(true);
  });

  test('pipeline: --require promotes a service into the core set', () => {
    const record = greenRecord([{ service: 'seo', status: 'skipped', output: null, error: null, reason: 'awaiting the public-repo go' }]);

    expect(evaluatePipeline(record).pass, 'skip tolerated by default').toBe(true);
    const strict = evaluatePipeline(record, { require: ['seo'] });
    expect(strict.pass).toBe(false);
    expect(strict.failures[0]).toMatch(/seo: CORE service skipped/);
  });

  test('pipeline: the graduated seeds are core now — a campaigns/search skip fails a full run', () => {
    for (const service of ['campaigns', 'search', 'account', 'captcha']) {
      expect(CORE_SERVICES.includes(service), `${service} graduated into the core spine`).toBeTruthy();
    }

    const record = greenRecord();
    record.services.find((s) => s.service === 'campaigns').status = 'skipped';
    record.services.find((s) => s.service === 'campaigns').reason = 'missing SENDGRID_API_KEY';

    const verdict = evaluatePipeline(record);
    expect(verdict.pass).toBe(false);
    expect(verdict.failures[0]).toMatch(/campaigns: CORE service skipped/);
  });

  test('pipeline: a gated publish leg records a tolerated (non-core) skip', () => {
    const record = greenRecord([{
      service: 'deploy:desktop',
      status: 'skipped',
      output: null,
      error: null,
      reason: 'publish leg gated — pass --publish (releases/dispatches are gated)',
    }]);

    const verdict = evaluatePipeline(record);
    expect(verdict.pass, 'gated publish skip never fails the run').toBe(true);
    expect(verdict.skips[0]).toMatch(/deploy:desktop — publish leg gated/);
  });

  test('pipeline: deploy legs ride the same rules — an error leg fails, a green leg passes as non-core', () => {
    const ok = greenRecord([{ service: 'deploy:web', status: 'success', output: null, error: null }]);
    expect(evaluatePipeline(ok).pass).toBe(true);

    const bad = greenRecord([{ service: 'deploy:backend', status: 'error', output: null, error: 'exit 1' }]);
    const verdict = evaluatePipeline(bad);
    expect(verdict.pass).toBe(false);
    expect(verdict.failures[0]).toMatch(/deploy:backend: error — exit 1/);
  });

  // Every target's bare `omega deploy` is a CI dispatch. The pipeline is the
  // LOCAL lane, so the rows it can deploy from this machine say `direct`.
  test('pipeline: web and backend deploy direct from this machine, desktop and extension through the verb', () => {
    const direct = ['npm', 'run', 'deploy', '--', '--direct'];
    const verb = ['npx', 'omega', 'deploy'];
    expect(deployLeg('web')).toStrictEqual(direct);
    expect(deployLeg('backend'), 'the backend leg deploys from this machine, not through CI').toStrictEqual(direct);
    expect(deployLeg('desktop'), 'a gated publish leg, never a local one').toStrictEqual(verb);
    expect(deployLeg('extension'), 'a gated publish leg, never a local one').toStrictEqual(verb);
  });

  test('pipeline: the publish legs, and so the ship list, are exactly desktop and extension', () => {
    expect(TARGET_TYPE_ROWS.filter((row) => row.publishes).map((row) => row.id)).toStrictEqual(['desktop', 'extension']);
  });

  test('pipeline: verify targets follow the deploy legs; --verify alone sweeps every verifiable target', () => {
    expect(resolveVerifyTargets({ deploy: 'web,backend' }, ['web', 'backend']), 'deploying verifies what was deployed').toStrictEqual(['web', 'backend']);
    expect(resolveVerifyTargets({ verify: true }, []), '--verify alone is the post-hoc sweep').toStrictEqual(['web']);
    expect(resolveVerifyTargets({}, []), 'no deploy, no --verify → no sweep').toStrictEqual([]);
  });

  test('pipeline: the manage child names the verb — a bare CLI walks nothing now (#229)', () => {
    expect(buildChildArgs({}), 'the child IS the walk — without the verb it would print help and the pipeline would find no run record').toStrictEqual(['manage', '--continue-on-error']);
    expect(buildChildArgs({ service: 'payment', dryRun: true }), 'the verb leads; the run flags follow unchanged').toStrictEqual(['manage', '--continue-on-error', '--service=payment', '--dry-run']);
  });

  test('pipeline: the value-less flags are declared, and its value flags keep their values undeclared', () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');

    for (const flag of ['dry-run', 'verify', 'publish']) {
      expect(BOOLEAN_FLAGS.includes(flag), `--${flag} takes no value, so it must be declared boolean`).toBeTruthy();
    }

    // The value flags need no list: the parse's rule carries them, in the space
    // form and the `=` form alike.
    const argv = parseArgv(['pipeline', '--service', 'payment', '--require=sendgrid,captcha', '--verify'], { booleans: BOOLEAN_FLAGS });
    expect(argv.service).toBe('payment');
    expect(argv.require).toBe('sendgrid,captcha');
    expect(argv.verify).toBe(true);
    expect(argv._).toStrictEqual(['pipeline']);
  });

  test('pipeline: verify rows land AFTER the deploy legs and ride the same judging rules', async () => {
    const record = greenRecord();
    const brandConfig = { brand: { url: 'https://playground.omegajs.dev' }, cloud: { config: { projectId: 'omegajs-playground' } } };
    const fetchImpl = async () => ({ status: 500, headers: { get: () => 'text/html' }, text: async () => '' });
    const resolve = async () => ['203.0.113.7'];

    record.services.push({ service: 'deploy:web', status: 'success', output: null, error: null });
    record.services.push(...await runVerifyLegs(['web'], brandConfig, { fetch: fetchImpl, resolve }));

    const services = record.services.map((entry) => entry.service);
    expect(services.indexOf('deploy:web') < services.indexOf('verify:site'), 'the sweep runs after the deploy leg').toBeTruthy();

    const verdict = evaluatePipeline(record);
    expect(verdict.pass, 'a failed check fails the pipeline like a failed deploy leg').toBe(false);
    expect(verdict.failures.some((failure) => /verify:site: error — .*500/.test(failure))).toBeTruthy();
  });

  test('pipeline: a demo-only brand records verify:* as tolerated gated skips', async () => {
    const record = greenRecord();
    const demoConfig = { brand: { url: 'https://sandbox-brand.example.com' }, cloud: { config: { projectId: 'demo-sandbox-brand' } } };

    record.services.push(...await runVerifyLegs(['web'], demoConfig, {}));

    const verdict = evaluatePipeline(record);
    expect(verdict.pass, 'gated verify skips never fail the run').toBe(true);
    expect(verdict.skips.filter((skip) => skip.startsWith('verify:')).length).toBe(3);
  });

  test('pipeline: headless Google consent fails FAST with the seeding instruction (no server, no 5-min wait)', async () => {
    const { GoogleOAuth2Client } = require('../src/lib/google-auth.js');
    const client = new GoogleOAuth2Client({
      clientId: 'x',
      clientSecret: 'y',
      scopes: ['https://www.googleapis.com/auth/webmasters'],
      tokenStorePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'omega-auth-')), 'tokens.json'),
    });

    process.env.OMEGA_NON_INTERACTIVE = '1';
    try {
      const started = Date.now();
      await expect(client.getAccessToken()).rejects.toThrow(/Google consent required \(scopes: .*webmasters\) — run the service once interactively/);
      expect(Date.now() - started < 2000, 'must fail fast, not camp on the callback server').toBeTruthy();
    } finally {
      delete process.env.OMEGA_NON_INTERACTIVE;
    }
  });

  test('pipeline: findRunRecord returns the newest record at/after `since`, null otherwise', () => {
    const brandRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-pipeline-'));
    const runsDir = path.join(brandRoot, '.omega', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });

    expect(findRunRecord(brandRoot, 0), 'empty dir → null').toBe(null);

    fs.writeFileSync(path.join(runsDir, 'old.json'), JSON.stringify({ services: [{ service: 'old' }] }));
    const oldTime = Date.now() - 60_000;
    fs.utimesSync(path.join(runsDir, 'old.json'), oldTime / 1000, oldTime / 1000);

    fs.writeFileSync(path.join(runsDir, 'new.json'), JSON.stringify({ services: [{ service: 'new' }] }));

    const found = findRunRecord(brandRoot, Date.now() - 5_000);
    expect(found).toBeTruthy();
    expect(found.record.services[0].service).toBe('new');
    expect(findRunRecord(brandRoot, Date.now() + 60_000), 'nothing after future cutoff').toBe(null);
  });
});
