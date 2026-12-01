/**
 * CLI verb contract (#229) — `omega manage` is the ONE name for the service
 * walk, and a bare `omega` prints help and touches nothing. The walk command
 * module is stubbed before cli.js resolves it, so "did the bare invocation
 * walk this brand?" is observable in-process without running anything.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const path = require('node:path');

const managePath = require.resolve('../src/commands/manage.js');
const manageCalls = [];
require.cache[managePath] = {
  id: managePath,
  filename: managePath,
  path: path.dirname(managePath),
  loaded: true,
  exports: async (options) => {
    manageCalls.push(options);
  },
};

const Main = require('../src/cli.js');

/** Run fn with console.log captured; returns the joined lines. */
async function captureLogAsync(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    await fn();
  } finally {
    console.log = original;
  }
  return lines.join('\n');
}

describe('cli', () => {
  test('cli: a bare omega prints help and runs NOTHING — no walk, no writes', async () => {
    manageCalls.length = 0;
    const priorExitCode = process.exitCode;

    const text = await captureLogAsync(() => new Main({}).process({ _: [] }));

    expect(manageCalls.length, 'a bare CLI must never reconcile a brand behind the operator').toBe(0);
    expect(text).toMatch(/Usage/);
    expect(process.exitCode, 'printing help is a success').not.toBe(1);
    process.exitCode = priorExitCode;
  });

  test('cli: the help names the three verbs and the fresh-brand path', async () => {
    const text = await captureLogAsync(() => new Main({}).process({ _: [] }));

    expect(text, 'the walk verb').toMatch(/omega manage/);
    expect(text, 'the dev stack').toMatch(/omega dev/);
    expect(text, 'the publish verb').toMatch(/omega deploy/);
    expect(text, 'and how a stranger starts a brand at all').toMatch(/omega onboard/);
  });

  test('cli: omega manage runs the walk, with its flags intact', async () => {
    manageCalls.length = 0;

    await new Main({}).process({ _: ['manage'], service: 'assets', dryRun: true });

    expect(manageCalls.length).toBe(1);
    expect(manageCalls[0].service, '--service reaches the walk').toBe('assets');
    expect(manageCalls[0].dryRun).toBe(true);
  });

  test('cli: the walk answers to ONE name — the old positional aliases are gone', async () => {
    manageCalls.length = 0;
    const priorExitCode = process.exitCode;

    await captureLogAsync(() => new Main({}).process({ _: [] , m: true }));
    await captureLogAsync(() => new Main({}).process({ _: ['run'] }));

    expect(manageCalls.length, '`-m` and `run` no longer walk anything').toBe(0);
    process.exitCode = priorExitCode;
  });
});
