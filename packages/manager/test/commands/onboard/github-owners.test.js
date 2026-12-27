/**
 * The GitHub owners the wizard offers for `repo.owner`: every owner the signed-in
 * GitHub CLI can see (the user and its orgs), ordered "create a new org" first,
 * then the best match, then the rest alphabetically. The CLI is an injected
 * exec answering canned output; nothing here reaches GitHub.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');
const { replaceEnv } = require('@omega.js/devkit/test/replace-env');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const jetpack = require('fs-jetpack');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../../lib/machine-floor.js');

const { listOwners, orderOwners, askOwner } = require('../../../src/lib/github-owners.js');
const { createGh, ghOnPath } = require('../../lib/fake-gh.js');
const { openTtyPrompt } = require('../../lib/interactive.js');

// A runner the code does not read falls through to the `gh` on PATH: the fake, signed out, for the whole file.
replaceEnv(ghOnPath().env);

const MANAGER = path.join(__dirname, '..', '..', '..');

const owner = (login, kind = 'org') => ({ login, kind });

/** Each entry (a login, an owner, or a `{ name, value }` choice) by its login; one naming no given owner reads `create`. */
function labels(ordered, owners) {
  const logins = owners.map((entry) => entry.login);
  return ordered.map((entry) => {
    const login = typeof entry === 'string' ? entry : (entry.login ?? entry.value);
    return logins.includes(login) ? login : 'create';
  });
}

describe('github-owners', () => {
  test('listOwners: the signed-in user and every org it can see, each with its kind', () => {
    const owners = listOwners({ execFn: createGh({ user: 'jane', orgs: ['zeta', 'acme'] }) });

    const byLogin = [...owners].sort((a, b) => a.login.localeCompare(b.login));
    assert.deepStrictEqual(byLogin, [
      { login: 'acme', kind: 'org' },
      { login: 'jane', kind: 'user' },
      { login: 'zeta', kind: 'org' },
    ]);
  });

  test('owners zeta, acme, beta and brand id acme read: create a new org, acme, beta, zeta', () => {
    const owners = [owner('zeta'), owner('acme'), owner('beta')];

    const ordered = orderOwners(owners, { brandId: 'acme' });

    assert.deepStrictEqual(labels(ordered, owners), ['create', 'acme', 'beta', 'zeta']);
  });

  test('the org that already holds <brand id>-omega is the best match, ahead of the alphabetical rest', () => {
    const owners = [owner('beta'), owner('zz-holder'), owner('alpha')];

    const ordered = orderOwners(owners, { brandId: 'acme', repoHolder: 'zz-holder' });

    assert.deepStrictEqual(labels(ordered, owners), ['create', 'zz-holder', 'alpha', 'beta']);
  });

  // ─── One runner seam: execFn(file, args) ─────────────────────────────────────
  test('askOwner runs every gh call through the injected execFn, the program named first', async (t) => {
    const gh = createGh({ user: 'jane', orgs: ['acme', 'beta'] });
    const files = [];
    const execFn = (file, args, options) => {
      files.push(file);
      return gh(file, args, options);
    };
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const asked = askOwner({ brandId: 'acme', execFn });
    await tty.answer('beta', '\r');

    assert.strictEqual(await asked, 'acme', 'Enter takes the best match from the injected runner\'s list');
    assert.ok(files.length > 0, 'the owners came through the injected runner');
    assert.ok(files.every((file) => file === 'gh'), JSON.stringify(files));
  });

  test('askOwner: a sign-in that may not list the organizations is told which permission it lacks, never that it is signed out', async (t) => {
    const lines = captureConsole(t);
    const signedIn = createGh({ user: 'jane' });
    const execFn = (file, args, options) => {
      if (args[1] !== 'user/orgs') return signedIn(file, args, options);
      const stderr = 'gh: You need at least read:org scope or user scope to list your organizations. (HTTP 403)\ngh: This API operation needs the "read:org" scope. To request it, run:  gh auth refresh -h github.com -s read:org\n';
      throw Object.assign(new Error('gh exited 1'), { stderr });
    };

    assert.strictEqual(await askOwner({ brandId: 'acme', execFn, env: {} }), null);

    const said = stripVTControlCharacters(lines.join('\n'));
    assert.match(said, /The GitHub sign-in is missing the permission "read:org": .*Run `gh auth refresh -h github\.com -s read:org`/);
    assert.match(said, /Set repo\.owner in config\/omega\.json5 later\./);
    assert.ok(!said.includes('not signed in'), said);
    assert.strictEqual(await askOwner({ brandId: 'acme', defaultOwner: 'someone', execFn, env: {} }), 'someone', 'the origin remote still answers');
  });

  test('the fake gh takes (file, args) only: called with the words alone, it throws', () => {
    const gh = createGh({ user: 'jane' });

    assert.throws(() => gh(['api', 'user']), { message: /call as \('gh', args\)/ });
    assert.deepStrictEqual(gh.calls, [], 'the wrong form answers nothing');
    assert.strictEqual(JSON.parse(gh('gh', ['api', 'user'])).login, 'jane');
  });

  test('no file under packages/manager/src names ghExec, claudeExec or runGh', () => {
    const src = jetpack.cwd(path.join(MANAGER, 'src'));

    const naming = src.find({ matching: '**/*' }).filter((file) => /\b(ghExec|claudeExec|runGh)\b/.test(src.read(file)));

    assert.deepStrictEqual(naming, []);
  });

  test('the repo service\'s roles suite uses the one fake gh and defines none of its own', () => {
    const text = jetpack.read(path.join(MANAGER, 'test', 'services', 'repo', 'roles.test.js'));

    assert.match(text, /require\('\.\.\/\.\.\/lib\/fake-gh\.js'\)/);
    assert.doesNotMatch(text, /function\s+fakeGh\s*\(/);
    assert.doesNotMatch(text, /\.calls\s*=\s*\[\]/, 'no runner of its own records calls');
  });
});
