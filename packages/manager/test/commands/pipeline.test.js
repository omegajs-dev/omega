/**
 * Pipeline command tests: the assertion engine (evaluatePipeline) and the
 * run-record discovery, both pure/local, and two runs, each over one service
 * that is offline. The full cycle is live: it is exercised on
 * demand against the playground (`omega pipeline`), never here.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, run } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');
const { dryRunLine } = require('@omega.js/devkit/dry-run');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../lib/machine-floor.js');

const { evaluatePipeline, findRunRecord, resolveVerifyTargets, buildChildArgs, CORE_SERVICES, deployLeg } = require('../../src/commands/pipeline.js');
const { runVerifyLegs } = require('../../src/lib/verify-live.js');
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
    assert.strictEqual(verdict.pass, true);
    assert.deepStrictEqual(verdict.failures, []);
  });

  test('pipeline: any service error fails, naming the service and error', () => {
    const record = greenRecord([{ service: 'campaigns', status: 'error', output: null, error: 'SendGrid API error (429): Too Many Requests' }]);
    const verdict = evaluatePipeline(record);
    assert.strictEqual(verdict.pass, false);
    assert.match(verdict.failures[0], /campaigns: error \(SendGrid API error \(429\)/);
  });

  test('pipeline: core service skipped = seed missing = fail; non-core skip is listed, not failed', () => {
    const record = greenRecord([{ service: 'advertising', status: 'skipped', output: null, error: null, reason: 'no advertising.providers.adsense.client configured' }]);
    record.services.find((s) => s.service === 'edge').status = 'skipped';
    record.services.find((s) => s.service === 'edge').reason = 'missing CLOUDFLARE_TOKEN — add to the brand .env';

    const verdict = evaluatePipeline(record);
    assert.strictEqual(verdict.pass, false);
    assert.match(verdict.failures[0], /edge: CORE service skipped: missing CLOUDFLARE_TOKEN/);
    assert.strictEqual(verdict.skips.length, 1);
    assert.match(verdict.skips[0], /advertising: no advertising\.providers\.adsense\.client/);
  });

  test('pipeline: full run missing a core service fails; --service scoping waives presence', () => {
    const record = { services: [{ service: 'repo', status: 'success', output: null, error: null }] };

    const full = evaluatePipeline(record);
    assert.strictEqual(full.pass, false);
    assert.ok(full.failures.some((f) => /cloud: CORE service missing/.test(f)));

    const scoped = evaluatePipeline(record, { scoped: true });
    assert.strictEqual(scoped.pass, true);
  });

  test('pipeline: --require promotes a service into the core set', () => {
    const record = greenRecord([{ service: 'seo', status: 'skipped', output: null, error: null, reason: 'awaiting the public-repo go' }]);

    assert.strictEqual(evaluatePipeline(record).pass, true, 'skip tolerated by default');
    const strict = evaluatePipeline(record, { require: ['seo'] });
    assert.strictEqual(strict.pass, false);
    assert.match(strict.failures[0], /seo: CORE service skipped/);
  });

  test('pipeline: campaigns, search, account and captcha are core, so a campaigns/search skip fails a full run', () => {
    for (const service of ['campaigns', 'search', 'account', 'captcha']) {
      assert.ok(CORE_SERVICES.includes(service), `${service} is in the core spine`);
    }

    const record = greenRecord();
    record.services.find((s) => s.service === 'campaigns').status = 'skipped';
    record.services.find((s) => s.service === 'campaigns').reason = 'missing SENDGRID_API_KEY';

    const verdict = evaluatePipeline(record);
    assert.strictEqual(verdict.pass, false);
    assert.match(verdict.failures[0], /campaigns: CORE service skipped/);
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
    assert.strictEqual(verdict.pass, true, 'gated publish skip never fails the run');
    assert.match(verdict.skips[0], /deploy:desktop: publish leg gated/);
  });

  test('pipeline: deploy legs ride the same rules — an error leg fails, a green leg passes as non-core', () => {
    const ok = greenRecord([{ service: 'deploy:web', status: 'success', output: null, error: null }]);
    assert.strictEqual(evaluatePipeline(ok).pass, true);

    const bad = greenRecord([{ service: 'deploy:backend', status: 'error', output: null, error: 'exit 1' }]);
    const verdict = evaluatePipeline(bad);
    assert.strictEqual(verdict.pass, false);
    assert.match(verdict.failures[0], /deploy:backend: error \(exit 1\)/);
  });

  // Every target's bare `omega deploy` is a CI dispatch. The pipeline is the
  // LOCAL lane, so the rows it can deploy from this machine say `direct`.
  test('pipeline: web and backend deploy direct from this machine, desktop and extension through the verb', () => {
    const direct = ['npm', 'run', 'deploy', '--', '--direct'];
    const verb = ['npx', 'omega', 'deploy'];
    assert.deepStrictEqual(deployLeg('web'), direct);
    assert.deepStrictEqual(deployLeg('backend'), direct, 'the backend leg deploys from this machine, not through CI');
    assert.deepStrictEqual(deployLeg('desktop'), verb, 'a gated publish leg, never a local one');
    assert.deepStrictEqual(deployLeg('extension'), verb, 'a gated publish leg, never a local one');
  });

  test('pipeline: the publish legs, and so the ship list, are exactly desktop and extension', () => {
    assert.deepStrictEqual(TARGET_TYPE_ROWS.filter((row) => row.publishes).map((row) => row.id), ['desktop', 'extension']);
  });

  test('pipeline: verify targets follow the deploy legs; --verify alone sweeps every verifiable target', () => {
    assert.deepStrictEqual(resolveVerifyTargets({ deploy: 'web,backend' }, ['web', 'backend']), ['web', 'backend'], 'deploying verifies what was deployed');
    assert.deepStrictEqual(resolveVerifyTargets({ verify: true }, []), ['web'], '--verify alone is the post-hoc sweep');
    assert.deepStrictEqual(resolveVerifyTargets({}, []), [], 'no deploy, no --verify → no sweep');
  });

  test('pipeline: the manage child names the verb, since a bare CLI walks nothing', () => {
    assert.deepStrictEqual(buildChildArgs({}), ['manage', '--continue-on-error'], 'the child IS the walk — without the verb it would print help and the pipeline would find no run record');
    assert.deepStrictEqual(buildChildArgs({ service: 'payment', dryRun: true }), ['manage', '--continue-on-error', '--service=payment', '--dry-run'], 'the verb leads; the run flags follow unchanged');
  });

  test('pipeline: a value-less flag is true and never eats the next token, and its value flags keep their values undeclared', () => {
    const { BOOLEAN_FLAGS } = require('../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    for (const flag of ['dry-run', 'verify', 'publish']) {
      const argv = parse(['pipeline', `--${flag}`, 'extra']);
      assert.strictEqual(argv[flag], true, `--${flag}`);
      assert.deepStrictEqual(argv._, ['pipeline', 'extra'], `--${flag}`);
    }

    // The value flags need no list: the parse's rule carries them, in the space
    // form and the `=` form alike.
    const argv = parse(['pipeline', '--service', 'payment', '--require=sendgrid,captcha', '--verify']);
    assert.strictEqual(argv.service, 'payment');
    assert.strictEqual(argv.require, 'sendgrid,captcha');
    assert.strictEqual(argv.verify, true);
    assert.deepStrictEqual(argv._, ['pipeline']);
  });

  test('pipeline: verify rows land AFTER the deploy legs and ride the same judging rules', async () => {
    const record = greenRecord();
    const brandConfig = { brand: { url: 'https://playground.omegajs.dev' }, cloud: { config: { projectId: 'omegajs-playground' } } };
    const fetchImpl = async () => ({ status: 500, headers: { get: () => 'text/html' }, text: async () => '' });
    const resolve = async () => ['203.0.113.7'];

    record.services.push({ service: 'deploy:web', status: 'success', output: null, error: null });
    record.services.push(...await runVerifyLegs(['web'], brandConfig, { fetch: fetchImpl, resolve }));

    const services = record.services.map((entry) => entry.service);
    assert.ok(services.indexOf('deploy:web') < services.indexOf('verify:site'), 'the sweep runs after the deploy leg');

    const verdict = evaluatePipeline(record);
    assert.strictEqual(verdict.pass, false, 'a failed check fails the pipeline like a failed deploy leg');
    assert.ok(verdict.failures.some((failure) => /verify:site: error \(.*500/.test(failure)), verdict.failures.join('\n'));
  });

  test('pipeline: a demo-only brand records verify:* as tolerated gated skips', async () => {
    const record = greenRecord();
    const demoConfig = { brand: { url: 'https://sandbox-brand.example.com' }, cloud: { config: { projectId: 'demo-sandbox-brand' } } };

    record.services.push(...await runVerifyLegs(['web'], demoConfig, {}));

    const verdict = evaluatePipeline(record);
    assert.strictEqual(verdict.pass, true, 'gated verify skips never fail the run');
    assert.strictEqual(verdict.skips.filter((skip) => skip.startsWith('verify:')).length, 3);
  });

  /** Run `omega pipeline` over one service and a backend whose own `deploy` script writes down the env it holds: its answer, that note, and whether the machine's brand list was written. */
  function runDeployLeg(...flags) {
    const root = mkTmp('omega-pipeline-deploy-');
    const files = {
      'config/omega.json5': "{ brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' }, targets: { backend: { type: 'backend', projectType: 'custom' } } }",
      'package.json': '{ "name": "fixture-brand", "private": true, "workspaces": ["targets/*"] }',
      '.env': 'BRAND_PROBE="base"\nGOOGLE_ANALYTICS_SECRET_BACKEND="made-up"\n',
      '.env.production': 'BRAND_PROBE="production"\n',
      'targets/backend/package.json': '{ "name": "backend", "scripts": { "deploy": "node publish.js" } }',
      'targets/backend/publish.js': "const { BRAND_PROBE, GOOGLE_ANALYTICS_SECRET } = process.env;\nrequire('node:fs').writeFileSync('held.json', JSON.stringify({ BRAND_PROBE, GOOGLE_ANALYTICS_SECRET }));\n",
    };
    for (const [file, contents] of Object.entries(files)) jetpack.write(path.join(root, file), contents);
    const home = mkTmp('omega-pipeline-home-');
    const env = ownEnv({ OMEGA_HOME: home, OMEGA_ENVIRONMENT: undefined, TERM_PROGRAM: 'vscode', GOOGLE_ANALYTICS_SECRET: undefined });

    const { status, output } = run(process.execPath, [require.resolve('../../src/cli-run.js'), 'pipeline', '--deploy=backend', ...flags], { cwd: root, env });
    return { status, output, held: jetpack.read(path.join(root, 'targets', 'backend', 'held.json'), 'json'), listed: fs.existsSync(path.join(home, 'brands.json')) };
  }

  test("pipeline: a custom-mode backend's own `deploy` script starts with its target's keys, the production overlay over the base", () => {
    // It steps aside without its flag, so the walk ahead of the deploy reaches nothing
    const { status, output, held } = runDeployLeg('--service=migrations');

    assert.strictEqual(status, 0, output);
    assert.deepStrictEqual(held, { BRAND_PROBE: 'production', GOOGLE_ANALYTICS_SECRET: 'made-up' });
  });

  test('pipeline: a dry run deploys nothing: the leg is named, and its row is a skip', () => {
    const { status, output, held, listed } = runDeployLeg('--service=workspace', '--dry-run');

    assert.strictEqual(held, undefined, 'the deploy script ran');
    assert.strictEqual(listed, false, 'the machine\'s brand list was written');
    assert.strictEqual(status, 0, output);
    assert.ok(output.includes(dryRunLine('run npm run deploy -- --direct in targets/backend')), output);
    assert.match(stripVTControlCharacters(output), /⊘ deploy:backend/);
  });

  test('pipeline: findRunRecord returns the newest record at/after `since`, null otherwise', () => {
    const brandRoot = mkTmp('omega-pipeline-');
    const runsDir = path.join(brandRoot, '.omega', 'runs');
    fs.mkdirSync(runsDir, { recursive: true });

    assert.strictEqual(findRunRecord(brandRoot, 0), null, 'empty dir → null');

    fs.writeFileSync(path.join(runsDir, 'old.json'), JSON.stringify({ services: [{ service: 'old' }] }));
    const oldTime = Date.now() - 60_000;
    fs.utimesSync(path.join(runsDir, 'old.json'), oldTime / 1000, oldTime / 1000);

    fs.writeFileSync(path.join(runsDir, 'new.json'), JSON.stringify({ services: [{ service: 'new' }] }));

    const found = findRunRecord(brandRoot, Date.now() - 5_000);
    assert.ok(found);
    assert.strictEqual(found.record.services[0].service, 'new');
    assert.strictEqual(findRunRecord(brandRoot, Date.now() + 60_000), null, 'nothing after future cutoff');
  });
});
