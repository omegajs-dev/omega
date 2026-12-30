/**
 * GitHub Actions secret publishing and deleting: the `gh` boundary is stubbed
 * everywhere, since the suite must never touch a real repo. Pins: the exact argv
 * (value NOT in it), stdin delivery of the value, the loud failure when gh is
 * missing or signed out, and per-key failure isolation.
 */
const { describe, test } = require('@omega.js/devkit/test');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const assert = require('node:assert/strict');

const actionsSecrets = require('../../../../src/actions-secrets.js');
const { assertGhReady } = require('../../../../src/github-repo.js');

const { buildSecretArgs, setActionsSecret, publishActionsSecrets, listActionsSecrets, deleteActionsSecrets } = actionsSecrets;

const quiet = { log() {}, warn() {}, error() {} };

describe('actions-secrets', () => {
  test('buildSecretArgs: gh argv carries the key and repo, never the value', () => {
    assert.deepStrictEqual(buildSecretArgs({ repo: 'acme/site', key: 'OPENAI_API_KEY' }), ['secret', 'set', 'OPENAI_API_KEY', '--repo', 'acme/site']);

    assert.throws(() => buildSecretArgs({ repo: 'site', key: 'A' }), { message: /repo must be "owner\/name"/ });
    assert.throws(() => buildSecretArgs({ repo: '', key: 'A' }), { message: /repo must be "owner\/name"/ });
    assert.throws(() => buildSecretArgs({ repo: 'acme/site', key: '9BAD' }), { message: /invalid secret name/ });
    assert.throws(() => buildSecretArgs({ repo: 'acme/site' }), { message: /invalid secret name/ });
  });

  test('setActionsSecret: the value is delivered on stdin, not argv', () => {
    const calls = [];
    setActionsSecret({
      repo: 'acme/site',
      key: 'GH_TOKEN',
      value: 'ghp_supersecret',
      execFn: (file, args, options) => { calls.push({ file, args, options }); return ''; },
    });

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].file, 'gh');
    assert.deepStrictEqual(calls[0].args, ['secret', 'set', 'GH_TOKEN', '--repo', 'acme/site']);
    assert.strictEqual(calls[0].options.input, 'ghp_supersecret', 'value rides stdin');
    assert.ok(!calls[0].args.some((a) => a.includes('ghp_supersecret')), 'value never appears in argv');
  });

  test('assertGhReady: its one home is github-repo.js, and it proves the login with `gh api user`', () => {
    assert.strictEqual(actionsSecrets.assertGhReady, undefined, 'actions-secrets keeps no copy of its own');

    const calls = [];
    assertGhReady({ execFn: (file, args) => { calls.push([file, ...args]); return ''; } });
    assert.deepStrictEqual(calls, [['gh', '--version'], ['gh', 'api', 'user']]);
  });

  test('publishActionsSecrets: every key set once, in order, each value on stdin', () => {
    const calls = [];
    const result = publishActionsSecrets({
      repo: 'acme/site',
      secrets: { GH_TOKEN: 'tok', OPENAI_API_KEY: 'sk-1' },
      logger: quiet,
      execFn: (file, args, options) => { calls.push({ args, input: (options || {}).input }); return ''; },
    });

    assert.deepStrictEqual(result.published, ['GH_TOKEN', 'OPENAI_API_KEY']);
    assert.deepStrictEqual(result.failed, []);
    assert.deepStrictEqual(calls.map((c) => c.args.join(' ')), [
      '--version',
      'api user',
      'secret set GH_TOKEN --repo acme/site',
      'secret set OPENAI_API_KEY --repo acme/site',
    ]);
    assert.deepStrictEqual(calls.slice(2).map((c) => c.input), ['tok', 'sk-1']);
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
    assert.deepStrictEqual(calls, ['--version'], 'nothing was published');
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
    assert.ok(!calls.some((call) => call.startsWith('secret set')), `nothing was published: ${calls.join(' | ')}`);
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

    assert.deepStrictEqual(result.published, ['GOOD', 'ALSO_GOOD']);
    assert.deepStrictEqual(result.failed.map((f) => f.key), ['BAD']);
    assert.match(result.failed[0].message, /403/);
  });

  test('publishActionsSecrets: a key GitHub refuses the token for carries the line for the missing permission, any other gh\'s own reason, and none a piece of its value', { skip: NO_RECORDED_TOOLS }, () => {
    const { env, ran } = recordTools({
      gh: {
        'secret set REFUSED': { status: 1, stderr: 'failed to set secret "REFUSED": HTTP 403: Resource not accessible by personal access token\nmore\n' },
        'secret set ECHOED': { status: 1, stderr: 'cannot read "line two of the key\n' },
        'secret set SHORT': { status: 1, stderr: 'bad value: pin\n' },
      },
    });
    const told = [];

    const { published, failed } = publishActionsSecrets({
      repo: 'acme/site',
      secrets: { REFUSED: 'ghp_supersecret', ECHOED: 'line one\nline two of the key, and more', SHORT: 'pin', GOOD: 'fine' },
      logger: { ...quiet, error: (line) => told.push(line) },
      env: { ...env, GH_TOKEN: 'made-up' },
    });

    assert.deepStrictEqual(published, ['GOOD']);
    const [{ key, message }, ...others] = failed;
    assert.strictEqual(key, 'REFUSED');
    assert.ok(message.startsWith('GH_TOKEN is missing the permission "repo": without it omega cannot make the brand\'s repos, set their secrets and Pages, or start a deploy. '), message);
    assert.match(message, /Resource not accessible by personal access token/);
    assert.ok(!message.includes('ghp_supersecret'), message);
    assert.deepStrictEqual(others, [
      { key: 'ECHOED', message: 'Command failed: gh secret set ECHOED --repo acme/site' },
      { key: 'SHORT', message: 'Command failed: gh secret set SHORT --repo acme/site' },
    ]);
    assert.deepStrictEqual(told, failed.map((entry) => `Failed to publish secret ${entry.key}: ${entry.message}`));
    assert.strictEqual(ran().length, 5, 'every key is tried after the sign-in check');
  });

  test('listActionsSecrets: the name of each secret the repo has, and an error when GitHub does not tell', { skip: NO_RECORDED_TOOLS }, () => {
    const { env } = recordTools({
      gh: {
        'secret list --repo acme/site': { stdout: JSON.stringify([{ name: 'GH_TOKEN' }, { name: 'OPENAI_API_KEY' }]) },
        'secret list --repo acme/empty': { stdout: '[]' },
        'secret list --repo acme/hidden': { status: 1, stderr: 'HTTP 404: Not Found\n' },
      },
    });

    assert.deepStrictEqual(listActionsSecrets({ repo: 'acme/site', env }), ['GH_TOKEN', 'OPENAI_API_KEY']);
    assert.deepStrictEqual(listActionsSecrets({ repo: 'acme/empty', env }), []);
    assert.throws(() => listActionsSecrets({ repo: 'acme/hidden', env }), /404/);
  });

  // Two targets that deploy at once can both find the same old key
  test('deleteActionsSecrets: a key that is gone already counts as deleted, and a refused one is named with gh\'s reason, every key tried', { skip: NO_RECORDED_TOOLS }, () => {
    const { env, ran } = recordTools({
      gh: {
        'secret delete REFUSED': { status: 1, stderr: 'failed to delete secret REFUSED: HTTP 403: Must have admin rights to Repository.\n' },
        'secret delete GONE': { status: 1, stderr: 'failed to delete secret GONE: HTTP 404: Not Found (https://api.github.com/repos/acme/site/actions/secrets/GONE)\n' },
      },
    });

    const { deleted, failed } = deleteActionsSecrets({ repo: 'acme/site', keys: ['REFUSED', 'GONE', 'OLD'], env });

    assert.deepStrictEqual(deleted, ['GONE', 'OLD']);
    assert.deepStrictEqual(failed.map(({ key }) => key), ['REFUSED']);
    assert.match(failed[0].message, /HTTP 403: Must have admin rights to Repository/);
    assert.deepStrictEqual(ran().filter((command) => command.startsWith('gh secret ')), [
      'gh secret delete REFUSED --repo acme/site',
      'gh secret delete GONE --repo acme/site',
      'gh secret delete OLD --repo acme/site',
    ]);
  });

  test('publishActionsSecrets: an empty map is a no-op, and gh is never even probed', () => {
    const result = publishActionsSecrets({
      repo: 'acme/site',
      secrets: {},
      logger: quiet,
      execFn: () => { throw new Error('gh must not run'); },
    });
    assert.deepStrictEqual(result, { published: [], failed: [] });
  });
});
