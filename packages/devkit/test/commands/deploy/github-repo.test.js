/**
 * The GitHub repo boundary. The `gh` seam is stubbed everywhere, or a stand-in
 * program first on a case's own PATH: the suite must never touch a real repo.
 * Pins: the exact argv (an array, never a shell string), create vs reconcile vs
 * dry-run plan, the Pages lane's pending answer before the first deploy, the
 * plan read that decides a website repo's visibility, and which of GitHub's
 * refusals are a permission the sign-in or the token lacks.
 */
const { describe, test, ownEnv, writeTree } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { missingPermissions } = require('@omega.js/config/env-permissions');
const { envSchemaEntry } = require('@omega.js/config/env-schema');
const { gh, ghJson, httpStatus, isNotFound, getRepo, ensureRepo, getPages, ensurePages, ownerPlan, ghState, assertGhReady } = require('../../../src/github-repo.js');

const quiet = { log() {} };

/**
 * A `gh` stub answering per ARGV, recording every call. An argv nobody answered
 * is a 404, the shape gh gives a missing repo, branch or Pages site.
 * @param {object} answers - argv joined by spaces → stdout string.
 * @returns {{ calls: Array<{ file: string, args: string[] }>, execFn: Function }}
 */
function ghStub(answers) {
  const calls = [];

  const execFn = (file, args) => {
    calls.push({ file, args });
    const answer = answers[args.join(' ')];
    if (answer === undefined) {
      const error = new Error('gh exited 1');
      error.stderr = Buffer.from('gh: Not Found (HTTP 404)');
      throw error;
    }
    return answer;
  };

  return { calls, execFn };
}

const REPO = JSON.stringify({ full_name: 'acme/acme-web', private: true, homepage: 'https://old.acme.com' });

/** What a `gh` call throws when gh prints <stderr> and exits 1, run with <env>. */
function failedCall(args, stderr, env = {}) {
  const execFn = () => { throw Object.assign(new Error('gh exited 1'), { stderr: Buffer.from(stderr) }); };
  try {
    gh(args, { execFn, env });
  } catch (error) {
    return error;
  }
  return assert.fail('a call gh failed threw nothing');
}

/** The line gh adds under an answer whose headers name a scope the sign-in lacks. */
const suggests = (scope) => `gh: This API operation needs the "${scope}" scope. To request it, run:  gh auth refresh -h github.com -s ${scope}\n`;

// `gh repo create` goes over GraphQL, whose answers carry no status
const NO_CREATE = 'GraphQL: Resource not accessible by personal access token (createRepository)\n';

// ─── The GitHub CLI check: installed, then signed in by a real call ─────────

const INSTALL_LINE = 'GitHub CLI (gh) is not installed. Install from: https://cli.github.com/';

/**
 * A `gh` that answers the two probes as told, recording every call's argv.
 * `authStatus` is how `gh auth status` exits, which no check may ask.
 * @param {object} answers - { version, apiUser, authStatus }, each true to pass.
 * @returns {{ calls: string[][], execFn: Function }}
 */
function probeStub({ version = true, apiUser = true, authStatus = true }) {
  const calls = [];
  const execFn = (file, args) => {
    calls.push([file, ...args]);
    const fail = (message) => { throw Object.assign(new Error(message), { status: 1, stderr: Buffer.from(message) }); };
    if (args[0] === '--version') return version ? 'gh version 2.100.0' : fail('spawnSync gh ENOENT');
    if (args[0] === 'api' && args[1] === 'user') return apiUser ? '{"login":"acme"}' : fail('gh: Bad credentials (HTTP 401)');
    if (args[0] === 'auth' && args[1] === 'status') return authStatus ? 'Logged in' : fail('The token in GH_TOKEN is invalid');
    return fail(`no answer for gh ${args.join(' ')}`);
  };
  return { calls, execFn };
}

describe('github-repo', () => {
  test('gh: one argv array, never a shell string, and the failure carries gh stderr', () => {
    const { calls, execFn } = ghStub({ 'api user': '{"login":"acme"}' });

    assert.strictEqual(gh(['api', 'user'], { execFn }), '{"login":"acme"}');
    assert.deepStrictEqual(calls[0], { file: 'gh', args: ['api', 'user'] });
    assert.ok(calls.every((call) => Array.isArray(call.args)), 'the command is an argv array: a config value can never inject');

    assert.throws(() => gh(['api', 'orgs/nope'], { execFn }), { message: /gh api orgs\/nope failed: .*Not Found/ });
  });

  test('gh: an env of the caller\'s own names the gh that runs, and reaches it', { skip: process.platform === 'win32' && 'no shell-script stand-in on Windows' }, () => {
    const bin = writeTree({ gh: '#!/bin/sh\necho "stand-in gh: $* as $GH_TOKEN"\n' }, 'stand-in-gh-');
    fs.chmodSync(path.join(bin, 'gh'), 0o755);
    const env = ownEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_TOKEN: 'own-token' });

    assert.strictEqual(gh(['api', 'user'], { env }).trim(), 'stand-in gh: api user as own-token');
  });

  test('gh: a timeout option bounds the call, and a call that hits it fails like any other', () => {
    const seen = [];
    const execFn = (file, args, opts) => {
      seen.push(opts.timeout);
      if (opts.timeout === 5) {
        const error = new Error('spawnSync gh ETIMEDOUT');
        error.stderr = Buffer.from('');
        throw error;
      }
      return '{"login":"acme"}';
    };

    assert.strictEqual(gh(['api', 'user'], { execFn }), '{"login":"acme"}');
    assert.strictEqual(seen[0], undefined, 'no timeout unless asked: an ensure may take as long as it takes');
    assert.throws(() => gh(['api', 'user'], { execFn, timeout: 5 }), { message: /gh api user failed: .*ETIMEDOUT/ });
    assert.strictEqual(seen[1], 5, 'the timeout reaches the exec');
  });

  test('ghJson: the body parsed, null when gh printed nothing, and a body that is not JSON raises the JSON error', () => {
    const { execFn } = ghStub({ 'api user': '{"login":"acme"}\n', 'api empty': '\n', 'api page': '<html>Bad gateway</html>' });

    assert.deepStrictEqual(ghJson(['api', 'user'], { execFn }), { login: 'acme' });
    assert.strictEqual(ghJson(['api', 'empty'], { execFn }), null);
    assert.throws(() => ghJson(['api', 'page'], { execFn }), { name: 'SyntaxError' });
  });

  test('httpStatus and isNotFound: the status gh printed on stderr, whichever line, never a 404 in the call or the message', () => {
    const rows = [
      [failedCall(['api', 'repos/acme/tool'], 'gh: Not Found (HTTP 404)\n'), 404],
      [failedCall(['api', 'repos/acme/tool'], 'a newer gh is out\ngh: Not Found (HTTP 404)\n'), 404],
      [failedCall(['api', 'repos/acme/tool-404'], 'gh: Server Error (HTTP 500)\n'), 500],
      [failedCall(['api', 'repos/acme/tool-404'], 'error connecting to api.github.com\n'), null],
      [new SyntaxError('HTTP 404 is not valid JSON'), null],
    ];

    for (const [error, status] of rows) {
      assert.strictEqual(httpStatus(error), status, error.message);
      assert.strictEqual(isNotFound(error), status === 404, error.message);
    }
  });

  // ─── A permission the sign-in or the token lacks ─────────────────────────────
  // The second call is the plan's, whose permission is another one: what GitHub names wins
  for (const [args, scope] of [
    [['api', 'orgs/acme/actions/runner-groups'], 'admin:org'],
    [['api', 'orgs/acme'], 'read:org'],
    [['api', 'repos/acme/acme-omega/contents/.github/workflows/web-build.yml', '-X', 'PUT'], 'workflow'],
  ]) {
    test(`gh: a 403 that names the scope ${scope} on "gh ${args[1]}" is the line for GitHub's sign-in, with the command that adds it`, () => {
      const error = failedCall(args, `gh: Must have admin rights to Repository. (HTTP 403)\n${suggests(scope)}`);

      const [line, said] = error.message.split('(GitHub said: ');
      assert.ok(line.startsWith(`The GitHub sign-in is missing the permission "${scope}": without it omega cannot `), error.message);
      assert.ok(line.includes(`gh auth refresh -h github.com -s ${scope}`), error.message);
      assert.match(said, /Must have admin rights to Repository/);
      assert.strictEqual(httpStatus(error), 403, 'the error still carries what gh printed');
    });
  }

  // A fine-grained token lists no scope, so the call says which permission it is
  for (const [args, said, name] of [
    [['api', 'repos/acme/acme-web', '-X', 'PATCH', '-F', 'private=true'], 'gh: Resource not accessible by personal access token (HTTP 403)\n', 'repo'],
    [['secret', 'set', 'ACME_KEY', '--repo', 'acme/acme-omega'], 'failed to fetch public key: HTTP 403: Resource not accessible by personal access token (https://api.github.com/repos/acme/acme-omega/actions/secrets/public-key)\n', 'repo'],
    [['api', 'orgs/acme/actions/runner-groups'], 'gh: Resource not accessible by personal access token (HTTP 403)\n', 'admin:org'],
    [['repo', 'create', 'acme/acme-omega', '--private'], NO_CREATE, 'repo'],
  ]) {
    test(`gh: a GH_TOKEN GitHub refuses "gh ${args.slice(0, 2).join(' ')}" to is named with ${name} and its page, and no command`, () => {
      const { message } = failedCall(args, said, { GH_TOKEN: 'made-up' });

      assert.ok(message.startsWith(`GH_TOKEN is missing the permission "${name}"`), message);
      assert.ok(message.includes(`Add it at ${envSchemaEntry('GH_TOKEN').url} `), message);
      assert.match(message, /Resource not accessible by personal access token/);
      assert.ok(!message.includes('gh auth refresh'), message);
    });
  }

  for (const [why, stderr] of [
    ['the person is no admin of the repo', 'gh: Must have admin rights to Repository. (HTTP 403)\n'],
    ['the person may make no repo there', 'GraphQL: jane does not have the correct permissions to execute `CreateRepository` (createRepository)\n'],
    ['there were too many calls', 'gh: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (HTTP 403)\n'],
    ['a 404 gh still suggests a scope for', `gh: Not Found (HTTP 404)\n${suggests('admin:org')}`],
  ]) {
    test(`gh: ${why}, so GitHub's own words stand`, () => {
      const args = ['api', 'repos/acme/acme-web'];

      const { message } = failedCall(args, stderr);

      assert.strictEqual(message, `gh ${args.join(' ')} failed: ${stderr.trim()}`);
    });
  }

  test('getRepo/getPages: a 404 is the answer "it does not exist", never a failure', () => {
    const { execFn } = ghStub({
      'api repos/acme/acme-web': REPO,
      'api repos/acme/acme-web/pages': JSON.stringify({ cname: 'acme.com', source: { branch: 'gh-pages' } }),
    });

    assert.strictEqual(getRepo('acme', 'acme-web', { execFn }).full_name, 'acme/acme-web');
    assert.strictEqual(getRepo('acme', 'missing', { execFn }), null);
    assert.strictEqual(getPages('acme', 'acme-web', { execFn }).cname, 'acme.com');
    assert.strictEqual(getPages('acme', 'missing', { execFn }), null);
  });

  test('ensureRepo: a missing repo is created at the declared visibility', () => {
    const { calls, execFn } = ghStub({ 'repo create acme/acme-web --public --description Acme website --homepage https://acme.com': '' });

    const result = ensureRepo(
      { owner: 'acme', name: 'acme-web', private: false, description: 'Acme website', homepage: 'https://acme.com' },
      { execFn },
    );

    assert.deepStrictEqual(result, { created: true, changed: false, planned: ['create acme/acme-web (public)'] });
    assert.deepStrictEqual(calls[1].args, [
      'repo', 'create', 'acme/acme-web', '--public', '--description', 'Acme website', '--homepage', 'https://acme.com',
    ]);
  });

  test('ensureRepo: a token that may not make the repo is named with repo, and that line is on the run\'s list', () => {
    const missing = ghStub({});
    const execFn = (file, args) => {
      if (args[0] !== 'repo') return missing.execFn(file, args);
      throw Object.assign(new Error('gh exited 1'), { stderr: Buffer.from(NO_CREATE) });
    };
    const env = { GH_TOKEN: 'made-up' };

    assert.throws(() => ensureRepo({ owner: 'acme', name: 'acme-omega' }, { execFn, env }), (error) => {
      assert.ok(error.message.startsWith('GH_TOKEN is missing the permission "repo"'), error.message);
      assert.deepStrictEqual(missingPermissions(env), [error.message]);
      return true;
    });
  });

  // The caller owns the WHY (a website repo is public because the org is on
  // the free plan, which only the manage walk knows). It hands the words in, so
  // nothing downstream has to match this line by string to append to it.
  test('ensureRepo: an optional reason rides the create line the plan prints', () => {
    const { execFn } = ghStub({ 'repo create acme/acme-web --public': '' });

    const result = ensureRepo(
      { owner: 'acme', name: 'acme-web', private: false, reason: 'free plan' },
      { execFn, dryRun: true },
    );

    assert.deepStrictEqual(result.planned, ['create acme/acme-web (public: free plan)']);
    assert.deepStrictEqual(ensureRepo({ owner: 'acme', name: 'acme-web', private: false }, { execFn, dryRun: true }).planned, ['create acme/acme-web (public)'], 'no reason, no colon: the line is the plain one every other role prints');
  });

  test('ensureRepo: a repo that must carry a commit asks for one (the releases repo)', () => {
    const { calls, execFn } = ghStub({ 'repo create acme/acme-releases --public --add-readme': '' });

    ensureRepo({ owner: 'acme', name: 'acme-releases', private: false, autoInit: true }, { execFn });

    assert.deepStrictEqual(calls[1].args, ['repo', 'create', 'acme/acme-releases', '--public', '--add-readme']);
  });

  test('ensureRepo: an existing repo is reconciled to the visibility and homepage it should have', () => {
    const { calls, execFn } = ghStub({
      'api repos/acme/acme-web': REPO,
      'api repos/acme/acme-web -X PATCH -F private=false -f homepage=https://acme.com': '{}',
    });

    const result = ensureRepo(
      { owner: 'acme', name: 'acme-web', private: false, homepage: 'https://acme.com' },
      { execFn },
    );

    assert.strictEqual(result.created, false);
    assert.strictEqual(result.changed, true);
    assert.deepStrictEqual(result.planned, ['acme/acme-web: private -> public', 'acme/acme-web: homepage -> https://acme.com']);
    // Typed with -F so the boolean arrives as a real JSON boolean, not "false".
    assert.deepStrictEqual(calls[1].args, [
      'api', 'repos/acme/acme-web', '-X', 'PATCH', '-F', 'private=false', '-f', 'homepage=https://acme.com',
    ]);
  });

  test('ensureRepo: a declared description that differs rides the one PATCH beside the homepage, and the plan names it', () => {
    const calls = [];
    const execFn = (file, args) => {
      calls.push(args);
      return args.includes('PATCH') ? '{}' : JSON.stringify({ ...JSON.parse(REPO), description: 'Typed by hand' });
    };

    const result = ensureRepo(
      { owner: 'acme', name: 'acme-web', private: true, description: 'Acme website', homepage: 'https://acme.com' },
      { execFn },
    );

    assert.strictEqual(result.changed, true);
    assert.deepStrictEqual([...result.planned].sort(), ['acme/acme-web: description -> Acme website', 'acme/acme-web: homepage -> https://acme.com']);
    const patches = calls.filter((args) => args.includes('PATCH'));
    assert.strictEqual(patches.length, 1, 'both facts in one write');
    assert.ok(patches[0].includes('description=Acme website') && patches[0].includes('homepage=https://acme.com'), patches[0].join(' '));
  });

  test('ensureRepo: a brand that declares no description, or an empty one, leaves GitHub\'s alone', () => {
    for (const declared of [{}, { description: '' }]) {
      const { calls, execFn } = ghStub({ 'api repos/acme/acme-web': JSON.stringify({ ...JSON.parse(REPO), description: 'Typed by hand' }) });

      const result = ensureRepo({ owner: 'acme', name: 'acme-web', private: true, ...declared }, { execFn });

      assert.deepStrictEqual(result, { created: false, changed: false, planned: [] });
      assert.strictEqual(calls.length, 1, 'the read alone');
    }
  });

  test('ensureRepo: a converged repo is left alone (idempotent)', () => {
    const { calls, execFn } = ghStub({ 'api repos/acme/acme-web': REPO });

    const result = ensureRepo({ owner: 'acme', name: 'acme-web', private: true, homepage: 'https://old.acme.com' }, { execFn });

    assert.deepStrictEqual(result, { created: false, changed: false, planned: [] });
    assert.strictEqual(calls.length, 1, 'the read alone: nothing to write');
  });

  test('ensureRepo: a dry run is the PLAN, with nothing touched', () => {
    const create = ghStub({});
    assert.deepStrictEqual(ensureRepo({ owner: 'acme', name: 'acme-web', private: false }, { dryRun: true, execFn: create.execFn }), { created: false, changed: false, missing: true, planned: ['create acme/acme-web (public)'] });
    assert.strictEqual(create.calls.length, 1, 'the existence read only');

    const reconcile = ghStub({ 'api repos/acme/acme-web': REPO });
    const result = ensureRepo({ owner: 'acme', name: 'acme-web', private: false }, { dryRun: true, execFn: reconcile.execFn });
    assert.deepStrictEqual(result, { created: false, changed: false, planned: ['acme/acme-web: private -> public'] });
    assert.strictEqual(reconcile.calls.length, 1, 'no PATCH under a dry run');
  });

  test('ensurePages: pending until the branch the first deploy pushes exists', () => {
    const { calls, execFn } = ghStub({ 'api repos/acme/acme-web': REPO });
    const heard = [];

    const result = ensurePages(
      { owner: 'acme', name: 'acme-web', branch: 'gh-pages', cname: 'acme.com' },
      { execFn, logger: { log: (line) => heard.push(line) } },
    );

    assert.deepStrictEqual(result, { created: false, changed: false, planned: [], pending: true });
    assert.ok(heard.some((line) => line.includes('Pages configures after the first deploy')), heard.join(' | '));
    assert.deepStrictEqual(calls.map((call) => call.args.join(' ')), ['api repos/acme/acme-web/branches/gh-pages']);
  });

  test('ensurePages: the branch exists and Pages is off, so it is turned on at the custom domain', () => {
    const { calls, execFn } = ghStub({
      'api repos/acme/acme-web/branches/gh-pages': '{"name":"gh-pages"}',
      'api repos/acme/acme-web/pages -X POST -f source[branch]=gh-pages -f source[path]=/': '{}',
      'api repos/acme/acme-web/pages -X PUT -f cname=acme.com': '{}',
    });

    const result = ensurePages({ owner: 'acme', name: 'acme-web', cname: 'acme.com' }, { execFn, logger: quiet });

    assert.strictEqual(result.created, true);
    assert.deepStrictEqual(result.planned, ['pages acme/acme-web: gh-pages -> acme.com']);
    assert.deepStrictEqual(calls.map((call) => call.args.join(' ')), [
      'api repos/acme/acme-web/branches/gh-pages',
      'api repos/acme/acme-web/pages',
      'api repos/acme/acme-web/pages -X POST -f source[branch]=gh-pages -f source[path]=/',
      'api repos/acme/acme-web/pages -X PUT -f cname=acme.com',
    ]);
  });

  test('ensurePages: a converged site is left alone; a drifted domain is moved', () => {
    const converged = ghStub({
      'api repos/acme/acme-web/branches/gh-pages': '{"name":"gh-pages"}',
      'api repos/acme/acme-web/pages': JSON.stringify({ cname: 'acme.com', source: { branch: 'gh-pages' } }),
    });
    assert.deepStrictEqual(ensurePages({ owner: 'acme', name: 'acme-web', cname: 'acme.com' }, { execFn: converged.execFn, logger: quiet }), { created: false, changed: false, planned: [] });
    assert.strictEqual(converged.calls.length, 2, 'two reads, no writes');

    const drifted = ghStub({
      'api repos/acme/acme-web/branches/gh-pages': '{"name":"gh-pages"}',
      'api repos/acme/acme-web/pages': JSON.stringify({ cname: 'old.acme.com', source: { branch: 'gh-pages' } }),
      'api repos/acme/acme-web/pages -X PUT -f cname=acme.com': '{}',
    });
    const result = ensurePages({ owner: 'acme', name: 'acme-web', cname: 'acme.com' }, { execFn: drifted.execFn, logger: quiet });
    assert.strictEqual(result.changed, true);
    assert.deepStrictEqual(result.planned, ['pages acme/acme-web: domain -> acme.com']);

    const dry = ghStub({
      'api repos/acme/acme-web/branches/gh-pages': '{"name":"gh-pages"}',
      'api repos/acme/acme-web/pages': JSON.stringify({ cname: 'old.acme.com', source: { branch: 'gh-pages' } }),
    });
    const plan = ensurePages({ owner: 'acme', name: 'acme-web', cname: 'acme.com' }, { dryRun: true, execFn: dry.execFn, logger: quiet });
    assert.deepStrictEqual(plan, { created: false, changed: false, planned: ['pages acme/acme-web: domain -> acme.com'] });
    assert.strictEqual(dry.calls.length, 2, 'no PUT under a dry run');
  });

  test('ownerPlan: the paid plan reads through; a free org and a USER owner both read free', () => {
    const team = ghStub({ 'api orgs/acme': JSON.stringify({ plan: { name: 'team' } }) });
    assert.strictEqual(ownerPlan('acme', { execFn: team.execFn }), 'team');

    const free = ghStub({ 'api orgs/acme': JSON.stringify({ plan: { name: 'free' } }) });
    assert.strictEqual(ownerPlan('acme', { execFn: free.execFn }), 'free');

    // A user account is not an org, so `orgs/<owner>` 404s: it cannot host a
    // private Pages site either, and guessing the other way publishes a site the
    // brand meant to keep private.
    const user = ghStub({});
    assert.strictEqual(ownerPlan('ianwieds', { execFn: user.execFn }), 'free');

    const planless = ghStub({ 'api orgs/acme': '{}' });
    assert.strictEqual(ownerPlan('acme', { execFn: planless.execFn }), 'free');
  });

  test('ghState: a gh whose --version fails is missing, and assertGhReady throws the install line', () => {
    const { execFn } = probeStub({ version: false });

    assert.strictEqual(ghState({ execFn }), 'missing');
    assert.throws(() => assertGhReady({ execFn }), (error) => error.message.includes(INSTALL_LINE));
  });

  test('ghState: an installed gh whose `gh api user` fails is signed out, and assertGhReady names gh auth login and GH_TOKEN', () => {
    const { execFn } = probeStub({ apiUser: false });

    assert.strictEqual(ghState({ execFn }), 'signed-out');
    assert.throws(() => assertGhReady({ execFn }), (error) => error.message.includes('gh auth login (or set GH_TOKEN in the brand .env)'));
  });

  test('assertGhReady: a failing `gh api user` keeps gh\'s first stderr line after the sign-in line', () => {
    const execFn = (file, args) => {
      if (args[0] === '--version') return 'gh version 2.100.0';
      const stderr = 'HTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/user)\nretry later\n';
      throw Object.assign(new Error('Command failed: gh api user'), { status: 1, stderr: Buffer.from(stderr) });
    };

    assert.throws(() => assertGhReady({ execFn }), (error) => error.message === 'GitHub CLI is not authenticated. Run: gh auth login (or set GH_TOKEN in the brand .env): HTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/user)');
  });

  test('ghState: both probes passing is ready, and assertGhReady returns', () => {
    const { calls, execFn } = probeStub({});

    assert.strictEqual(ghState({ execFn }), 'ready');
    assert.doesNotThrow(() => assertGhReady({ execFn }));
    assert.deepStrictEqual(calls.slice(0, 2), [['gh', '--version'], ['gh', 'api', 'user']], 'the two probes, in order');
  });

  test('ghState: a working GH_TOKEN that `gh auth status` refuses is ready, and auth status is never asked', () => {
    const { calls, execFn } = probeStub({ authStatus: false });

    assert.strictEqual(ghState({ execFn }), 'ready');
    assertGhReady({ execFn });
    assert.ok(calls.length > 0, 'the state was probed');
    assert.ok(!calls.some((call) => call.includes('auth') && call.includes('status')), JSON.stringify(calls));
  });
});
