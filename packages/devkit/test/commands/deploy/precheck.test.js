/**
 * Unit tests for src/deploy-precheck.js — the shared runner behind every
 * framework's `omega deploy` network precheck.
 *
 * The STEPS are each framework's; the guarantees tested here are the runner's:
 * the `--no-secrets` opt-out, list order, a soft failure (a throwing step warns
 * and the run continues, because a precheck reports), a FATAL step that stops
 * the run instead,
 * and the `dryRun` every step receives.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { runDeployPrecheck } = require('../../../src/deploy-precheck');

function recorder() {
  const lines = { log: [], warn: [] };
  return {
    lines,
    logger: { log: (l) => lines.log.push(l), warn: (l) => lines.warn.push(l), error: (l) => lines.warn.push(l) },
  };
}

function steps(names, throwing) {
  const ran = [];
  return {
    ran,
    steps: names.map((name) => ({
      name,
      run: () => {
        if (name === throwing) throw new Error(`${name} exploded`);
        ran.push(name);
      },
    })),
  };
}

describe('deploy-precheck', () => {
  test('--no-secrets skips every step and returns the opt-out marker', async () => {
    const { logger, lines } = recorder();
    const { ran, steps: list } = steps(['a', 'b']);

    const result = await runDeployPrecheck({ projectDir: '/tmp/x', options: { secrets: false }, logger, steps: list });

    assert.deepStrictEqual(result, { skipped: 'opt-out' });
    assert.deepStrictEqual(ran, [], 'no step runs');
    assert.match(lines.log.join('\n'), /--no-secrets/, 'the opt-out is announced');
  });

  test('steps run in list order and `ran` names the ones that finished', async () => {
    const { logger } = recorder();
    const { ran, steps: list } = steps(['first', 'second', 'third']);

    const result = await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list });

    assert.deepStrictEqual(ran, ['first', 'second', 'third']);
    assert.deepStrictEqual(result.ran, ran);
  });

  test('a throwing step is a warning, not a stop — a precheck reports', async () => {
    const { logger, lines } = recorder();
    const { ran, steps: list } = steps(['first', 'boom', 'third'], 'boom');

    const result = await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list });

    assert.deepStrictEqual(ran, ['first', 'third'], 'the run continues past the failure');
    assert.deepStrictEqual(result.ran, ['first', 'third'], 'a failed step is not reported as run');
    assert.match(lines.warn.join('\n'), /boom failed during the deploy precheck \(non-fatal\): boom exploded/);
  });

  test('every step gets the projectDir, the env object the caller passed and the two loggers', async () => {
    const { logger, lines } = recorder();
    const seen = [];
    const list = [{ name: 'probe', run: (input) => { seen.push(input); input.log('hi'); input.warn('careful'); } }];
    const env = { OMEGA_ENVIRONMENT: 'testing' };

    await runDeployPrecheck({ projectDir: '/tmp/target', options: {}, logger, env, steps: list });

    assert.strictEqual(seen[0].projectDir, '/tmp/target');
    assert.ok(seen[0].env === env, 'the very object, so a key a step writes reaches the deploy');
    assert.deepStrictEqual(lines.log, ['hi']);
    assert.deepStrictEqual(lines.warn, ['careful']);
  });

  test('a FATAL step STOPS the run: the deploy never reaches its dispatch', async () => {
    const { logger } = recorder();
    const ran = [];
    const list = [
      { name: 'first', run: () => ran.push('first') },
      { name: 'push-secrets', fatal: true, run: () => { throw new Error('3 secret(s) are empty'); } },
      { name: 'third', run: () => ran.push('third') },
    ];

    await assert.rejects((() => runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list }))(), { message: /push-secrets failed during the deploy precheck: 3 secret\(s\) are empty/ });

    assert.deepStrictEqual(ran, ['first'], 'nothing after the fatal step runs');
  });

  test('a step that answers failed keys failed: fatal, it stops the run naming each one and its reason', async () => {
    const { logger, lines } = recorder();
    const run = () => ({ published: ['GOOD'], failed: [{ key: 'ONE', message: 'HTTP 403: no access' }, { key: 'TWO', message: 'HTTP 422: too long' }] });

    await assert.rejects(runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: [{ name: 'push-secrets', fatal: true, run }] }), {
      message: 'push-secrets failed during the deploy precheck: ONE: HTTP 403: no access; TWO: HTTP 422: too long',
    });

    assert.deepStrictEqual(await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: [{ name: 'soft', run }] }), { ran: [] });
    assert.strictEqual(lines.warn.length, 1);
    // Nothing failed is a step that ran
    assert.deepStrictEqual(await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: [{ name: 'all sent', fatal: true, run: () => ({ published: ['GOOD'], failed: [] }) }] }), { ran: ['all sent'] });
  });

  test('dryRun reaches every step, and defaults to false', async () => {
    const { logger } = recorder();
    const seen = [];
    const list = [{ name: 'probe', run: ({ dryRun }) => seen.push(dryRun) }];

    await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list, dryRun: true });
    await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list });

    assert.deepStrictEqual(seen, [true, false]);
  });
});
