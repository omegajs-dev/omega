/**
 * GitHub Actions secret publishing (#189) — the `gh` boundary is stubbed
 * everywhere: the suite must never touch a real repo. Pins: the exact argv
 * (value NOT in it), stdin delivery of the value, the loud failure when gh is
 * missing or signed out, and per-key failure isolation.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const assert = require('node:assert');

const actionsSecrets = require('../src/actions-secrets.js');
const { assertGhReady } = require('../src/github-repo.js');

const { buildSecretArgs, setActionsSecret, publishActionsSecrets } = actionsSecrets;

const quiet = { log() {}, warn() {}, error() {} };

describe('actions-secrets', () => {
  test('buildSecretArgs: gh argv carries the key and repo — never the value', () => {
    expect(buildSecretArgs({ repo: 'acme/site', key: 'OPENAI_API_KEY' })).toStrictEqual(['secret', 'set', 'OPENAI_API_KEY', '--repo', 'acme/site']);

    expect(() => buildSecretArgs({ repo: 'site', key: 'A' })).toThrow(/repo must be "owner\/name"/);
    expect(() => buildSecretArgs({ repo: '', key: 'A' })).toThrow(/repo must be "owner\/name"/);
    expect(() => buildSecretArgs({ repo: 'acme/site', key: '9BAD' })).toThrow(/invalid secret name/);
    expect(() => buildSecretArgs({ repo: 'acme/site' })).toThrow(/invalid secret name/);
  });

  test('setActionsSecret: the value is delivered on stdin, not argv', () => {
    const calls = [];
    setActionsSecret({
      repo: 'acme/site',
      key: 'GH_TOKEN',
      value: 'ghp_supersecret',
      execFn: (file, args, options) => { calls.push({ file, args, options }); return ''; },
    });

    expect(calls.length).toBe(1);
    expect(calls[0].file).toBe('gh');
    expect(calls[0].args).toStrictEqual(['secret', 'set', 'GH_TOKEN', '--repo', 'acme/site']);
    expect(calls[0].options.input, 'value rides stdin').toBe('ghp_supersecret');
    expect(!calls[0].args.some((a) => a.includes('ghp_supersecret')), 'value never appears in argv').toBeTruthy();
  });

  test('assertGhReady: its one home is github-repo.js, and it proves the login with `gh api user`', () => {
    expect(actionsSecrets.assertGhReady, 'actions-secrets keeps no copy of its own').toBe(undefined);

    const calls = [];
    assertGhReady({ execFn: (file, args) => { calls.push([file, ...args]); return ''; } });
    expect(calls).toStrictEqual([['gh', '--version'], ['gh', 'api', 'user']]);
  });

  test('publishActionsSecrets: every key set once, in order, each value on stdin', () => {
    const calls = [];
    const result = publishActionsSecrets({
      repo: 'acme/site',
      secrets: { GH_TOKEN: 'tok', OPENAI_API_KEY: 'sk-1' },
      logger: quiet,
      execFn: (file, args, options) => { calls.push({ args, input: (options || {}).input }); return ''; },
    });

    expect(result.published).toStrictEqual(['GH_TOKEN', 'OPENAI_API_KEY']);
    expect(result.failed).toStrictEqual([]);
    expect(calls.map((c) => c.args.join(' '))).toStrictEqual([
      '--version',
      'api user',
      'secret set GH_TOKEN --repo acme/site',
      'secret set OPENAI_API_KEY --repo acme/site',
    ]);
    expect(calls.slice(2).map((c) => c.input)).toStrictEqual(['tok', 'sk-1']);
  });

  test('publishActionsSecrets: no gh → throws the install line before any secret is attempted', () => {
    const calls = [];
    assert.throws(() => publishActionsSecrets({
        repo: 'acme/site',
        secrets: { A: '1' },
        logger: quiet,
        execFn: (file, args) => {
          calls.push(args.join(' '));
          throw new Error('spawnSync gh ENOENT');
        },
      }), (error) => /GitHub CLI \(gh\) is not installed/.test(error.message) && /--no-secrets/.test(error.message));
    expect(calls, 'nothing was published').toStrictEqual(['--version']);
  });

  test('publishActionsSecrets: a signed-out gh throws the sign-in line before any secret is written', () => {
    const calls = [];
    assert.throws(() => publishActionsSecrets({
        repo: 'acme/site',
        secrets: { A: '1' },
        logger: quiet,
        execFn: (file, args) => {
          calls.push(args.join(' '));
          if (args[0] === 'api' && args[1] === 'user') throw new Error('gh: Bad credentials (HTTP 401)');
          return '';
        },
      }), (error) => /gh auth login \(or set GH_TOKEN in the brand \.env\)/.test(error.message) && /--no-secrets/.test(error.message));
    expect(!calls.some((call) => call.startsWith('secret set')), `nothing was published: ${calls.join(' | ')}`).toBeTruthy();
  });

  test('publishActionsSecrets: one bad key is reported, the rest still publish', () => {
    const result = publishActionsSecrets({
      repo: 'acme/site',
      secrets: { GOOD: '1', BAD: '2', ALSO_GOOD: '3' },
      logger: quiet,
      execFn: (file, args) => {
        if (args[2] === 'BAD') throw new Error('HTTP 403: Resource not accessible');
        return '';
      },
    });

    expect(result.published).toStrictEqual(['GOOD', 'ALSO_GOOD']);
    expect(result.failed.map((f) => f.key)).toStrictEqual(['BAD']);
    expect(result.failed[0].message).toMatch(/403/);
  });

  test('publishActionsSecrets: an empty map is a no-op — gh is never even probed', () => {
    const result = publishActionsSecrets({
      repo: 'acme/site',
      secrets: {},
      logger: quiet,
      execFn: () => { throw new Error('gh must not run'); },
    });
    expect(result).toStrictEqual({ published: [], failed: [] });
  });
});
