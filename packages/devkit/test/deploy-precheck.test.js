/**
 * Unit tests for src/deploy-precheck.js — the shared runner behind every
 * framework's `omega deploy` network precheck
 * ([#675](https://github.com/Omega-JS-Stack/omega/issues/675)).
 *
 * The STEPS are each framework's; the guarantees tested here are the runner's:
 * the `--no-secrets` opt-out, list order, a soft failure (a throwing step warns
 * and the run continues, because a precheck reports), a FATAL step that stops
 * the run instead ([#891](https://github.com/Omega-JS-Stack/omega/issues/891)),
 * and the `dryRun` every step receives
 * ([#895](https://github.com/Omega-JS-Stack/omega/issues/895)).
 */

const { describe, test, expect } = require('@omega.js/devkit/test');

const { runDeployPrecheck } = require('../src/deploy-precheck');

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

    expect(result).toStrictEqual({ skipped: 'opt-out' });
    expect(ran, 'no step runs').toStrictEqual([]);
    expect(lines.log.join('\n'), 'the opt-out is announced').toMatch(/--no-secrets/);
  });

  test('steps run in list order and `ran` names the ones that finished', async () => {
    const { logger } = recorder();
    const { ran, steps: list } = steps(['first', 'second', 'third']);

    const result = await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list });

    expect(ran).toStrictEqual(['first', 'second', 'third']);
    expect(result.ran).toStrictEqual(ran);
  });

  test('a throwing step is a warning, not a stop — a precheck reports', async () => {
    const { logger, lines } = recorder();
    const { ran, steps: list } = steps(['first', 'boom', 'third'], 'boom');

    const result = await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list });

    expect(ran, 'the run continues past the failure').toStrictEqual(['first', 'third']);
    expect(result.ran, 'a failed step is not reported as run').toStrictEqual(['first', 'third']);
    expect(lines.warn.join('\n')).toMatch(/boom failed during the deploy precheck \(non-fatal\): boom exploded/);
  });

  test('every step gets the projectDir and the two loggers', async () => {
    const { logger, lines } = recorder();
    const seen = [];
    const list = [{ name: 'probe', run: (input) => { seen.push(input); input.log('hi'); input.warn('careful'); } }];

    await runDeployPrecheck({ projectDir: '/tmp/target', options: {}, logger, steps: list });

    expect(seen[0].projectDir).toBe('/tmp/target');
    expect(lines.log).toStrictEqual(['hi']);
    expect(lines.warn).toStrictEqual(['careful']);
  });

  test('a FATAL step STOPS the run: the deploy never reaches its dispatch (#891)', async () => {
    const { logger } = recorder();
    const ran = [];
    const list = [
      { name: 'first', run: () => ran.push('first') },
      { name: 'push-secrets', fatal: true, run: () => { throw new Error('3 secret(s) are empty'); } },
      { name: 'third', run: () => ran.push('third') },
    ];

    await expect((() => runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list }))()).rejects.toThrow(/push-secrets failed during the deploy precheck: 3 secret\(s\) are empty/);

    expect(ran, 'nothing after the fatal step runs').toStrictEqual(['first']);
  });

  test('dryRun reaches every step, and defaults to false (#895)', async () => {
    const { logger } = recorder();
    const seen = [];
    const list = [{ name: 'probe', run: ({ dryRun }) => seen.push(dryRun) }];

    await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list, dryRun: true });
    await runDeployPrecheck({ projectDir: '/tmp/x', options: {}, logger, steps: list });

    expect(seen).toStrictEqual([true, false]);
  });
});
