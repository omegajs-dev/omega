/**
 * The wizard journey, the last root end-to-end suite: births a four-target
 * brand OUTSIDE the monorepo from a real clone of the brand template, set up by
 * the real onboard wizard, links it, boots web + backend, probes the homepage,
 * and ends on a headless creds-scrubbed manage. Mechanics: devkit's journey-harness.
 * A CI run or OMEGA_SKIP_E2E=1 skips it (e2eSkipReason). Knobs:
 *   OMEGA_SKIP_JOURNEY=1    skip entirely (offline work, quick sequences)
 *   OMEGA_JOURNEY_KEEP=1    keep the temp brand after a green run
 *   OMEGA_JOURNEY_STRICT=1  unmet preconditions (network) fail, not skip
 */
const path = require('node:path');

const { describe, test, before, after, steps, needs, suiteTimeout, SPAWN_TIMEOUT } = require('@omega.js/devkit/test');
const { e2eSkipReason } = require('@omega.js/devkit/test/e2e-harness');
const { JourneyRun, TIMEOUTS, checkPreconditions } = require('@omega.js/devkit/test/journey-harness');
const { TEMPLATE_URL } = require('../../packages/manager/src/lib/template-marker.js');

// Above the sum of every stage's limit below, so the runner never ends the file before
// a slow stage has named itself: raise it with any of them.
suiteTimeout(10_000_000);

const MONOREPO_ROOT = path.join(__dirname, '..', '..');

// The full consumer shape: every framework target, classy defaults. The .invalid
// URL (RFC 2606) keeps the live probe off anyone's real domain. No service may error
// on a virgin brand but `publishing`, which refuses a declared store format whose keys
// a headless run cannot collect.
const SPEC = {
  id: 'journey-brand',
  origin: 'https://github.com/journey-org/journey-brand-omega.git',
  url: 'https://journey-brand.invalid',
  targets: ['web', 'backend', 'desktop', 'extension'],
  expect: { brandName: 'Journey Brand', themeId: 'classy' },
  // The runtime legs run gh signed out on purpose: the headless walk skips the
  // repo service for it, like a missing key.
  allowedServiceErrors: ['publishing'],
};

// A stage's ceiling where it sets none, past each wait the harness limits in such a stage: that
// limit ends first and says what was slow.
const STAGE_TIMEOUT = 900000;

const skip = process.env.OMEGA_SKIP_JOURNEY === '1' ? 'OMEGA_SKIP_JOURNEY=1' : e2eSkipReason(process.env);

describe('wizard journey', { skip: skip || needs('firebase', 'java') }, () => {
  let run = null;
  // Why the machine cannot run the journey; the first stage skips with it, and the rest follow.
  let unmet = null;
  const step = steps();

  /** One case per stage: the method runs against the shared run, its detail line printed. */
  const stage = (name, method, timeout = STAGE_TIMEOUT) => test(name, { timeout }, step(async (t) => {
    if (unmet) return t.skip(unmet);
    const detail = await run[method]();
    run.log(`    ${detail}`);
  }));

  before(async () => {
    const preconditions = await checkPreconditions(TEMPLATE_URL);
    if (!preconditions.ok) {
      unmet = `preconditions unmet: ${preconditions.missing.join('; ')}`;
      if (process.env.OMEGA_JOURNEY_STRICT === '1') throw new Error(`${unmet} (OMEGA_JOURNEY_STRICT=1)`);
      return;
    }

    run = new JourneyRun({
      monorepoRoot: MONOREPO_ROOT,
      spec: SPEC,
      logDir: path.join(MONOREPO_ROOT, '.temp', 'journey'),
      keep: process.env.OMEGA_JOURNEY_KEEP === '1',
    });
    run.log(`\nWizard journey: brand ${SPEC.id} (${SPEC.targets.join(', ')}) OUTSIDE the monorepo, logs in ${run.logDir}\n`);
  });

  after(async () => {
    // Unmet preconditions built no run
    if (run) await run.finish();
  });

  stage('the brand template clones as a "Use this template" copy', 'clone');
  stage(`onboard replaces the template with ${SPEC.id}`, 'onboard');
  stage('`omega i local` links every framework + the manager (one tree install)', 'link', TIMEOUTS.link + SPAWN_TIMEOUT);
  stage('`omega dev` boots web + backend emulator', 'bootDev');
  stage('homepage renders branded + themed', 'homepage');
  stage('sample content materialized (gitignored tree, rolling dates)', 'sampleContent');
  stage('dev stack shuts down cleanly, leaving no orphaned emulator', 'shutdown');
  stage('headless manage: update builds every target; no service errors beyond the allowed set', 'manage', TIMEOUTS.manage + SPAWN_TIMEOUT);
});
