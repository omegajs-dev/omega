/**
 * brand-check.js tests: after a commit of omega, every brand on the machine's list is
 * asked for what the commit's notes name, and the run stays red while one is open.
 *
 * Every run has an omega repo, brands and a machine list of its own in a scratch folder.
 * The real docs/shared/breaking-changes.md is only read, for the line each note opens with.
 *
 * Run: npm test -- scripts/brand-check.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, seeded, run, runOk, applyEnv, ownEnv, withEnv, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { registerNotes } = require('../packages/manager/src/lib/breaking-changes.js');
const { snapshot } = require('../packages/manager/test/lib/tree-snapshot.js');
const { lookOf, placesIn, brandCheck } = require('./brand-check.js');

const ROOT = path.join(__dirname, '..');
const REGISTER = 'docs/shared/breaking-changes.md';
const MANAGER = '@omega.js/manager';

// The day the rule starts: a section dated before it needs no line
const SINCE = '2026-12-29';

// Git reads this file alone, so nobody's name, signing key, hooks or ignore list, and speaks English
const HOME = mkTmp('omega-brand-check-home-');
jetpack.write(path.join(HOME, 'gitconfig'), '[user]\n\tname = Brand Check\n\temail = brand-check@example.com\n');
applyEnv({ HOME, XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: path.join(HOME, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' });

// ─── Fixtures ────────────────────────────────────────────────────────────────

const OLD = { date: '2026-11-02', title: 'an older shape', look: null };
const API = { date: '2027-01-05', title: 'the API has one address', look: '- Look for: `getApiUrl`.' };
const SITE = { date: '2027-01-06', title: 'the website has one address', look: '- Look for: `getWebsiteUrl`.' };
const STEP = { date: '2027-01-07', title: 'the backend goes first', look: '- Look for: by hand, every brand with a backend.' };
const LATER_STEP = { date: '2027-01-08', title: 'the push key is made anew', look: '- Look for: by hand, every brand with an app.' };

const titled = (note) => `${note.date}: ${note.title}`;

function register(notes) {
  const sections = notes.map(({ look, body = '- By hand, for code of your own: change it.', ...note }) => [
    `## ${titled(note)} ([#1](https://example.com/issues/1))`, ...(look ? [look] : []), body,
  ].join('\n\n'));
  return ['# Breaking changes', 'How to read it.', ...sections].join('\n\n').concat('\n');
}

const noteWith = (look) => registerNotes(register([{ ...API, look }]))[0];

const git = (cwd, ...args) => runOk('git', args, { cwd }).trim();

// Writes the files, commits the whole folder and answers the commit.
function commitIn(repo, files) {
  for (const [file, contents] of Object.entries(files)) jetpack.write(path.join(repo, file), contents);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'change');
  return git(repo, 'rev-parse', 'HEAD');
}

// omega's repo, its register one old section with no line, and two brands that hold no old name.
const seedWorld = seeded((dir) => {
  const repo = (name, files) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    git(path.join(dir, name), 'init', '-q', '-b', 'main');
    commitIn(path.join(dir, name), files);
  };

  repo('omega', {
    'package.json': JSON.stringify({ name: 'omega' }),
    '.gitignore': '.omega/\n',
    'packages/devkit/package.json': JSON.stringify({ name: '@omega.js/devkit', version: '1.2.3' }),
    'packages/manager/package.json': JSON.stringify({ name: MANAGER, version: '1.2.3' }),
    [REGISTER]: register([OLD]),
  });
  for (const id of ['alpha', 'beta']) {
    repo(path.join('brands', id), {
      'package.json': JSON.stringify({ name: id, private: true, devDependencies: { [MANAGER]: '*' } }),
      '.gitignore': 'node_modules/\n.env\nbuild/\n',
      'src/app.js': 'omega.url.api();\n',
    });
  }
});

// Links a brand's manager to an omega checkout, as `omega i local` leaves it.
function linkTo(brand, checkout) {
  const link = path.join(brand, 'node_modules', MANAGER);
  jetpack.remove(link);
  jetpack.dir(path.dirname(link));
  fs.symlinkSync(path.join(checkout, 'packages', 'manager'), link, 'junction');
}

/** A case's own machine: omega's repo, the brands named, linked to it and listed, and the calls of the check. */
function world(ids = ['alpha', 'beta']) {
  const dir = mkTmp('omega-brand-check-');
  seedWorld(dir);
  const omega = path.join(dir, 'omega');
  const brand = (id) => path.join(dir, 'brands', id);
  const home = path.join(dir, 'home');
  const env = ownEnv({ OMEGA_HOME: home });
  const recordFile = path.join(omega, '.omega', 'brand-check.json');

  const list = (roots) => jetpack.write(path.join(home, 'brands.json'), Object.fromEntries(
    Object.entries(roots).map(([id, root]) => [id, { root, name: id, url: `https://${id}.example`, updatedAt: '2027-01-01T00:00:00.000Z' }]),
  ));
  list(Object.fromEntries(ids.map((id) => [id, brand(id)])));
  for (const id of ids) linkTo(brand(id), omega);

  return {
    dir, omega, brand, env, list, recordFile,
    record: () => JSON.parse(fs.readFileSync(recordFile, 'utf8')),
    commit: (files) => commitIn(omega, files),
    commitNotes: (...notes) => commitIn(omega, { [REGISTER]: register([...notes, OLD]) }),
    hold: (id, files) => { for (const [file, contents] of Object.entries(files)) jetpack.write(path.join(brand(id), file), contents); },
    async check(...argv) {
      let said = '';
      const write = (text) => { said += text.endsWith('\n') ? text : `${text}\n`; };
      const code = await brandCheck(argv, { root: omega, env, write });
      return { code, lines: said.split('\n').filter(Boolean) };
    },
  };
}

// A second checkout of omega on the machine.
function copyOfOmega(w) {
  const copy = path.join(w.dir, 'omega-copy');
  git(w.dir, 'clone', '-q', w.omega, copy);
  return copy;
}

// The notes a red run names, `<date>: <title>` each.
const owedIn = ({ lines }) => lines.filter((line) => /^\d{4}-\d{2}-\d{2}: /.test(line)).sort();

// The places a red run names, `  <file>:<line>: <text>` each.
const placeLines = ({ lines }) => lines.filter((line) => /^ {2}\S+:\d+: /.test(line)).sort();

/**
 * A run whose search meets something: a git of its own, first on the PATH, does `deed` as the
 * search starts, then runs the real git. Nothing else lands a write or an end at that moment.
 */
async function checkWhile(w, deed, argv = []) {
  const PATH = [path.join(w.dir, 'bin'), process.env.PATH].join(path.delimiter);
  jetpack.write(path.join(w.dir, 'bin', 'git'), `#!/usr/bin/env node
    if (process.argv.includes('grep')) {
      ${deed}
    }
    const env = { ...process.env, PATH: ${JSON.stringify(process.env.PATH)} };
    process.exitCode = require('node:child_process').spawnSync('git', process.argv.slice(2), { stdio: 'inherit', env }).status;
  `, { mode: 0o755 });

  Object.assign(w.env, { PATH });
  return withEnv({ PATH }, () => w.check(...argv));
}

const nothingFor = (sha) => `No brand has to change for ${sha.slice(0, 7)}.`;

// ─── The line ────────────────────────────────────────────────────────────────

describe('brand-check: the line of a note', () => {
  test('each of the four forms answers its texts and its words', () => {
    const forms = {
      '- Look for: `getApiUrl`, `omega.isParent`.': { texts: ['getApiUrl', 'omega.isParent'], byHand: null },
      '- Look for: by hand, every brand with a backend.': { texts: [], byHand: 'every brand with a backend' },
      '- Look for: `getApiUrl`; by hand, every brand that sells.': { texts: ['getApiUrl'], byHand: 'every brand that sells' },
      '- Look for: nothing.': { texts: [], byHand: null },
    };

    for (const [look, answer] of Object.entries(forms)) assert.deepStrictEqual(lookOf(noteWith(look)), answer, look);
  });

  test('a line of none of the four forms throws and names its section', () => {
    const malformed = {
      'no dot at its end': '- Look for: `getApiUrl`',
      'a text of three characters': '- Look for: `url`.',
      'words where a text belongs': '- Look for: the old address.',
      'no bullet before it': 'Look for: `getApiUrl`.',
    };

    for (const [what, look] of Object.entries(malformed)) assert.throws(() => lookOf(noteWith(look)), new RegExp(API.title), what);
  });

  // ─── The real register ─────────────────────────────────────────────────────

  const realNotes = () => registerNotes(fs.readFileSync(path.join(ROOT, REGISTER), 'utf8'));

  test('the real register: each section since the rule began opens with a line of one of the four forms', () => {
    const without = realNotes().filter((note) => note.date >= SINCE && lookOf(note) === null);

    assert.deepStrictEqual(without.map(titled), []);
  });

  test('the real register: no section with a by-hand step says that nothing is to be looked for', () => {
    const saysNothing = (note) => {
      const look = lookOf(note);
      return look !== null && look.texts.length === 0 && look.byHand === null;
    };
    const wrong = realNotes().filter((note) => /\bBy hand(?!: nothing)/.test(note.body) && saysNothing(note));

    assert.deepStrictEqual(wrong.map(titled), []);
  });

  test('the real register: no brand under brands/ holds an old name it lists', () => {
    const texts = realNotes().flatMap((note) => lookOf(note)?.texts ?? []);
    assert.notDeepStrictEqual(texts, [], 'the register lists an old name');

    const left = trackedFiles(ROOT, [':(glob)brands/*/package.json']).map(path.dirname)
      .flatMap((brand) => placesIn(path.join(ROOT, brand), texts).map(({ file, line, text }) => `${brand}/${file}:${line}: ${text}`));

    assert.deepStrictEqual(left, []);
  });
});

// ─── What is owed ────────────────────────────────────────────────────────────

describe('brand-check: what a brand owes', () => {
  test('a commit that adds a note: that note is owed, an older one is not', async () => {
    const w = world(['alpha']);
    w.commitNotes(STEP);
    await w.check('--done', 'alpha', 'deployed the backend');
    w.commitNotes(LATER_STEP, STEP);

    assert.deepStrictEqual(owedIn(await w.check()), [titled(LATER_STEP)]);
  });

  test('a commit that mends a word inside an older note: nothing is owed', async () => {
    const w = world(['alpha']);
    w.commitNotes(STEP);
    await w.check('--done', 'alpha', 'deployed the backend');
    const sha = w.commitNotes({ ...STEP, body: '- By hand, for every backend: deploy it first.' });

    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(sha)] });
  });

  test('a commit that adds a text to an older note\'s line: that note is owed', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getWebsiteUrl();\n' });
    w.commitNotes(API);
    await w.check();
    w.commitNotes({ ...API, look: '- Look for: `getApiUrl`, `getWebsiteUrl`.' });

    assert.deepStrictEqual(owedIn(await w.check()), [titled(API)]);
  });

  test('two commits with a note each, and a brand last done before both: it owes both', async () => {
    const w = world(['alpha']);
    await w.check('--done', 'alpha', 'looked through');
    w.commitNotes(STEP);
    w.commitNotes(LATER_STEP, STEP);

    assert.deepStrictEqual(owedIn(await w.check()), [titled(STEP), titled(LATER_STEP)]);
  });

  test('a brand with no record owes each note with a line, and none without one', async () => {
    const w = world(['alpha']);
    w.commitNotes(LATER_STEP, STEP);

    assert.deepStrictEqual(owedIn(await w.check()), [titled(STEP), titled(LATER_STEP)]);
  });

  test('a note that is written and not committed is not owed', async () => {
    const w = world(['alpha']);
    jetpack.write(path.join(w.omega, REGISTER), register([STEP, OLD]));

    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(git(w.omega, 'rev-parse', 'HEAD'))] });
  });
});

// ─── The search ──────────────────────────────────────────────────────────────

describe('brand-check: the search', () => {
  const placesOf = (w, ...texts) => placesIn(w.brand('alpha'), texts).sort((a, b) => a.file.localeCompare(b.file));

  test('an old name in a tracked file and in a file git does not know yet: both places, with their lines', () => {
    const w = world(['alpha']);
    w.hold('alpha', {
      'src/app.js': 'start();\n  const api = getApiUrl();\n',
      'src/new.js': 'one();\ntwo();\nopen(getWebsiteUrl());\n',
    });

    assert.deepStrictEqual(placesOf(w, 'getApiUrl', 'getWebsiteUrl'), [
      { file: 'src/app.js', line: 2, text: 'const api = getApiUrl();' },
      { file: 'src/new.js', line: 3, text: 'open(getWebsiteUrl());' },
    ]);
  });

  test('an old name in node_modules, a .env, an ignored folder and a CHANGELOG.md is no place', () => {
    const w = world(['alpha']);
    w.hold('alpha', Object.fromEntries([
      'node_modules/some-package/index.js', '.env', 'build/app.js', 'CHANGELOG.md', 'targets/web/CHANGELOG.md', 'src/app.js',
    ].map((file) => [file, 'OLD="getApiUrl"\n'])));

    assert.deepStrictEqual(placesOf(w, 'getApiUrl'), [{ file: 'src/app.js', line: 1, text: 'OLD="getApiUrl"' }]);
  });

  test('a .env a brand tracks is no place, and nothing of it is printed', async () => {
    const w = world(['alpha']);
    commitIn(w.brand('alpha'), {
      '.gitignore': 'node_modules/\n',
      '.env': 'ROOT_KEY="getApiUrl"\n',
      'targets/backend/.env.production': 'LIVE_KEY="getApiUrl"\n',
      'targets/backend/api.js': 'getApiUrl();\n',
    });
    w.commitNotes(API);

    const checked = await w.check();

    assert.deepStrictEqual(placeLines(checked), ['  targets/backend/api.js:1: getApiUrl();']);
    assert.doesNotMatch(checked.lines.join('\n'), /ROOT_KEY|LIVE_KEY/);
  });

  test('a text is searched as it stands: a new name that ends alike is no place', () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'omega.environment.isTesting();\nomega-isTesting;\nOmega.isTesting();\n' });

    assert.deepStrictEqual(placesOf(w, 'omega.isTesting'), []);
  });

  test('a git that is set to go into submodules searches a brand all the same', () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    git(w.brand('alpha'), 'config', 'submodule.recurse', 'true');

    assert.deepStrictEqual(placesOf(w, 'getApiUrl'), [{ file: 'src/app.js', line: 1, text: 'getApiUrl();' }]);
  });

  test('a git that is set to print columns gives the line alone', () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    git(w.brand('alpha'), 'config', 'grep.column', 'true');

    assert.deepStrictEqual(placesOf(w, 'getApiUrl'), [{ file: 'src/app.js', line: 1, text: 'getApiUrl();' }]);
  });

  test('of a line of 5,000 characters at most 160 are printed', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': `${'getApiUrl();'.padEnd(5000, 'x')}\n` });
    w.commitNotes(API);

    const [place] = placeLines(await w.check());

    assert.match(place, /^ {2}src\/app\.js:1: \S.{0,159}$/);
  });
});

// ─── The run ─────────────────────────────────────────────────────────────────

describe('brand-check: the run', () => {
  test('a commit with no new note: one line, green, and no brand is searched', async () => {
    const w = world();
    w.commitNotes(API);
    await w.check();
    const sha = w.commit({ 'README.md': 'omega\n' });
    // Only a search reads this setting, and git ends on a value that is no number
    for (const id of ['alpha', 'beta']) git(w.brand(id), 'config', 'grep.threads', 'none');

    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(sha)] });
  });

  test('two brands and one that holds the old name: red, that one named with its place, the other recorded', async () => {
    const w = world();
    w.hold('alpha', { 'src/app.js': 'start();\nconst api = getApiUrl();\n' });
    const sha = w.commitNotes(API);

    const checked = await w.check();

    assert.strictEqual(checked.code, 1);
    assert.ok(checked.lines.includes(`1 of 2 brands are open at ${sha.slice(0, 7)}.`), checked.lines.join('\n'));
    const named = (id) => checked.lines.filter((line) => line.includes(id) && line.includes(w.brand(id)));
    assert.strictEqual(named('alpha').length, 1, 'the open brand and its folder');
    assert.doesNotMatch(named('alpha')[0], /\(omega/, 'a brand linked to this checkout runs the omega that was committed');
    assert.deepStrictEqual(named('beta'), []);
    assert.deepStrictEqual(placeLines(checked), ['  src/app.js:2: const api = getApiUrl();']);
    assert.deepStrictEqual(Object.keys(w.record()), ['beta']);
    assert.strictEqual(w.record().beta.commit, sha);
  });

  test('a red run ends on the next steps: the notes file and the two calls that close a brand', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    w.commitNotes(API);

    const { lines } = await w.check();

    const steps = lines.slice(lines.indexOf('  src/app.js:1: getApiUrl();') + 1).join('\n');
    for (const named of [REGISTER, '--done', '--leave']) assert.ok(steps.includes(named), `${named} in: ${steps}`);
  });

  test('the places were changed: the next run is green, and the one after it prints the one line', async () => {
    const w = world();
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    w.hold('beta', { 'src/app.js': 'getWebsiteUrl();\n' });
    const sha = w.commitNotes(SITE, API);
    assert.strictEqual((await w.check()).code, 1);

    for (const id of ['alpha', 'beta']) w.hold(id, { 'src/app.js': 'omega.url.api();\n' });

    assert.deepStrictEqual(await w.check(), {
      code: 0, lines: [`All 2 brands are up to ${sha.slice(0, 7)}: nothing old is left of 2 new notes.`],
    });
    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(sha)] });
  });

  test('a note that is by hand: every brand is open until --done, whose words are kept', async () => {
    const w = world();
    const sha = w.commitNotes(STEP);
    const asked = `  by hand, every brand with a backend: ${titled(STEP)}`;
    const askedOf = async () => {
      const { code, lines } = await w.check();
      return { code, asked: lines.filter((line) => line === asked).length };
    };

    assert.deepStrictEqual(await askedOf(), { code: 1, asked: 2 });
    await w.check('--done', 'alpha', 'deployed the backend');
    assert.deepStrictEqual(await askedOf(), { code: 1, asked: 1 });
    await w.check('--done', 'beta', 'has no backend');
    assert.deepStrictEqual(await askedOf(), { code: 0, asked: 0 });

    assert.deepStrictEqual(w.record(), {
      alpha: { commit: sha, why: 'deployed the backend' }, beta: { commit: sha, why: 'has no backend' },
    });
  });

  test('--done names what it closes: each place and each step by hand, a note of a later commit included', async () => {
    const w = world(['alpha']);
    const SELLS = { ...API, look: '- Look for: `getApiUrl`; by hand, every brand that sells.' };
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\ngetWebsiteUrl();\n' });
    const done = async () => {
      const { lines } = await w.check('--done', 'alpha', 'looked through');
      return lines.filter((line) => /^alpha is done|^ {2}/.test(line));
    };

    const first = w.commitNotes(SELLS);
    assert.deepStrictEqual(await done(), [
      `alpha is done at ${first.slice(0, 7)}. That closes:`,
      '  src/app.js:1: getApiUrl();',
      `  by hand, every brand that sells: ${titled(SELLS)}`,
    ]);

    const later = w.commitNotes(SITE, SELLS);
    assert.deepStrictEqual(await done(), [`alpha is done at ${later.slice(0, 7)}. That closes:`, '  src/app.js:2: getWebsiteUrl();']);
    assert.deepStrictEqual(await done(), [`alpha is done at ${later.slice(0, 7)}.`], 'nothing is left to close');
  });

  // Nothing lands another call between the search and the write, so the git of the case writes its line as the search starts
  test('a --leave of another call while this one searches: both stand in the record', { skip: process.platform === 'win32' && 'the stand-in for git is a script with a #! line' }, async () => {
    for (const [argv, closed] of [[[], {}], [['--done', 'beta', 'has no app'], { why: 'has no app' }]]) {
      const w = world();
      w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
      const sha = w.commitNotes(API);
      const left = { commit: sha, why: 'waits for its next release' };
      await checkWhile(w, `
        const fs = require('node:fs');
        const file = ${JSON.stringify(w.recordFile)};
        const record = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        fs.mkdirSync(require('node:path').dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ ...record, alpha: ${JSON.stringify({ left })} }));
      `, argv);

      assert.deepStrictEqual(w.record(), { alpha: { left }, beta: { commit: sha, ...closed } }, argv.join(' '));
    }
  });

  test('a note that nothing is to be looked for asks nobody', async () => {
    const w = world(['alpha']);
    const sha = w.commitNotes({ ...API, look: '- Look for: nothing.', body: '- By hand: nothing.' });

    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(sha)] });
  });

  test('--leave: the run is green and names the brand, its reason and how far it is behind, after each later commit too', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\ngetWebsiteUrl();\n' });
    w.commitNotes(SITE, API);
    await w.check('--leave', 'alpha', 'waits for its next release');
    const leftOut = async () => {
      const { code, lines } = await w.check();
      return { code, left: lines.filter((line) => line.startsWith('Left out: ')) };
    };
    const named = { code: 0, left: ['Left out: alpha, 2 notes behind: waits for its next release'] };

    assert.deepStrictEqual(await leftOut(), named);
    w.commit({ 'README.md': 'omega\n' });
    assert.deepStrictEqual(await leftOut(), named);
  });

  test('a brand that was left out, and a later note that finds something in it: red, with the places of both notes', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\ngetWebsiteUrl();\n' });
    w.commitNotes(API);
    await w.check('--leave', 'alpha', 'waits for its next release');
    w.commitNotes(SITE, API);

    const checked = await w.check();

    assert.strictEqual(checked.code, 1);
    assert.deepStrictEqual(placeLines(checked), ['  src/app.js:1: getApiUrl();', '  src/app.js:2: getWebsiteUrl();']);
  });

  test('a brand that was left out stays so for a later note that finds nothing in it, and one by hand opens it again', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    w.commitNotes(API);
    await w.check('--leave', 'alpha', 'waits for its next release');

    w.commitNotes(SITE, API);
    const quiet = await w.check();
    assert.strictEqual(quiet.code, 0, quiet.lines.join('\n'));
    assert.ok(quiet.lines.includes('Left out: alpha, 2 notes behind: waits for its next release'), quiet.lines.join('\n'));

    w.commitNotes(STEP, SITE, API);
    const asked = await w.check();
    assert.strictEqual(asked.code, 1);
    assert.ok(asked.lines.includes(`  by hand, every brand with a backend: ${titled(STEP)}`), asked.lines.join('\n'));
  });

  test('a brand that was left out and changed since is recorded and named no more', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    const sha = w.commitNotes(API);
    await w.check('--leave', 'alpha', 'waits for its next release');
    w.hold('alpha', { 'src/app.js': 'omega.url.api();\n' });

    const { code, lines } = await w.check();

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(lines.filter((line) => line.includes('alpha')), []);
    assert.strictEqual(w.record().alpha.commit, sha);
    assert.ok(!('left' in w.record().alpha), 'a brand that is done is left out no more');
  });

  test('a call for a brand off the list, without words or for two brands is refused, and the record stays', async () => {
    const w = world();
    await w.check('--done', 'beta', 'looked through');
    const before = fs.readFileSync(w.recordFile, 'utf8');
    const refused = {
      'gamma is not on the list': ['--done', 'gamma', 'moved it'],
      'alpha is done with no words': ['--done', 'alpha'],
      'alpha is done with empty words': ['--done', 'alpha', ' '],
      'alpha is left out with no words': ['--leave', 'alpha'],
      'alpha and beta in one call': ['--done', 'alpha', 'moved it', '--done', 'beta', 'moved it'],
    };

    for (const [what, argv] of Object.entries(refused)) {
      const { code, lines } = await w.check(...argv);
      assert.strictEqual(code, 1, what);
      assert.match(lines.join('\n'), new RegExp(argv[1]), what);
      assert.strictEqual(fs.readFileSync(w.recordFile, 'utf8'), before, what);
    }
  });

  test('a brand whose folder is gone is not named, and its record stays', async () => {
    const w = world();
    for (const id of ['alpha', 'beta']) await w.check('--done', id, 'looked through');
    const before = w.record().alpha;
    jetpack.remove(w.brand('alpha'));
    w.commitNotes(STEP);

    const { code, lines } = await w.check();

    assert.strictEqual(code, 1, 'beta is asked');
    assert.deepStrictEqual(lines.filter((line) => line.includes('alpha')), []);
    assert.deepStrictEqual(w.record().alpha, before);
  });

  test('a brand inside a copy of omega\'s repo is passed over', async () => {
    const w = world(['alpha']);
    const gamma = path.join(copyOfOmega(w), 'brands', 'gamma');
    jetpack.write(path.join(gamma, 'src', 'app.js'), 'getApiUrl();\n');
    w.list({ alpha: w.brand('alpha'), gamma });
    w.commitNotes(API);

    const { code, lines } = await w.check();

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(lines.filter((line) => line.includes('gamma')), []);
    assert.deepStrictEqual(Object.keys(w.record()), ['alpha']);
  });

  test('a brand whose folder is no git repo: red, and named with git\'s own line', async () => {
    const w = world(['alpha']);
    jetpack.remove(path.join(w.brand('alpha'), '.git'));
    w.commitNotes(API);

    const { code, lines } = await w.check();

    assert.strictEqual(code, 1);
    const [said = ''] = lines.filter((line) => line.startsWith(`alpha: git could not search ${w.brand('alpha')}: `));
    assert.match(said, /not a git repository/, lines.join('\n'));
  });

  test('a file git may not read: the search failed, so the brand is open and not recorded', { skip: (process.platform === 'win32' || process.getuid() === 0) && 'this user may read every file' }, async () => {
    const w = world(['alpha']);
    w.commitNotes(API);
    fs.chmodSync(path.join(w.brand('alpha'), 'src', 'app.js'), 0o000);

    const { code, lines } = await w.check();

    assert.strictEqual(code, 1, lines.join('\n'));
    const [said = ''] = lines.filter((line) => line.startsWith(`alpha: git could not search ${w.brand('alpha')}: `));
    assert.match(said, /src\/app\.js/, lines.join('\n'));
    assert.ok(!fs.existsSync(w.recordFile) || !('alpha' in w.record()), 'a brand nobody could search is not done');
  });

  test('a file git may not read beside a place it found: the run names the file, and so does the --done that closes it', { skip: (process.platform === 'win32' || process.getuid() === 0) && 'this user may read every file' }, async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n', 'src/shut.js': 'getApiUrl();\n' });
    w.commitNotes(API);
    fs.chmodSync(path.join(w.brand('alpha'), 'src', 'shut.js'), 0o000);

    const run = await w.check();
    const closing = await w.check('--done', 'alpha', 'changed by hand');

    for (const { lines } of [run, closing]) {
      assert.match(lines.join('\n'), /alpha: git could not search .*src\/shut\.js/);
      assert.deepStrictEqual(placeLines({ lines }), ['  src/app.js:1: getApiUrl();']);
    }
  });

  test('a file git may not read is told by a git that speaks German too', { skip: (process.platform === 'win32' || process.getuid() === 0) && 'this user may read every file' }, async () => {
    const w = world(['alpha']);
    w.commitNotes(API);
    fs.chmodSync(path.join(w.brand('alpha'), 'src', 'app.js'), 0o000);
    Object.assign(w.env, { LC_ALL: 'de_DE.UTF-8', LANGUAGE: 'de' });

    const { code, lines } = await w.check();

    assert.strictEqual(code, 1, lines.join('\n'));
    assert.ok(!fs.existsSync(w.recordFile), 'a brand nobody could search is not done');
  });

  test('a folder git may not open: the search failed, so the brand is open and not recorded', { skip: (process.platform === 'win32' || process.getuid() === 0) && 'this user may read every file' }, async (t) => {
    const w = world(['alpha']);
    w.commitNotes(API);
    const shut = path.join(w.brand('alpha'), 'shut');
    fs.mkdirSync(shut);
    fs.chmodSync(shut, 0o000);
    t.after(() => fs.chmodSync(shut, 0o755));

    const { code, lines } = await w.check();

    assert.strictEqual(code, 1, lines.join('\n'));
    assert.match(lines.join('\n'), /alpha: git could not search .*shut/);
  });

  test('a git that is ended in the middle of its search found nothing out: the brand is open and not recorded', { skip: process.platform === 'win32' && 'a script is no program there' }, async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    w.commitNotes(API);

    const { code, lines } = await checkWhile(w, "process.kill(process.pid, 'SIGTERM');");

    assert.strictEqual(code, 1, lines.join('\n'));
    assert.match(lines.join('\n'), /alpha: git could not search .*SIGTERM/);
    assert.ok(!fs.existsSync(w.recordFile), 'a brand nobody could search is not done');
  });

  test('a brand that was left out and cannot be searched stays left out, git\'s line behind its reason', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\ngetWebsiteUrl();\n' });
    w.commitNotes(SITE, API);
    await w.check('--leave', 'alpha', 'waits for its next release');
    const before = w.record();
    jetpack.remove(path.join(w.brand('alpha'), '.git'));

    const { code, lines } = await w.check();

    assert.strictEqual(code, 0, lines.join('\n'));
    const [left = ''] = lines.filter((line) => line.startsWith('Left out: '));
    assert.match(left, /^Left out: alpha, 2 notes behind: waits for its next release.*not a git repository/);
    assert.deepStrictEqual(w.record(), before);
  });

  test('a list of brands that does not parse is an error, and one that is not there is no brand', async () => {
    const w = world(['alpha']);
    const list = path.join(w.env.OMEGA_HOME, 'brands.json');
    const sha = w.commitNotes(API);
    fs.writeFileSync(list, '{ "alpha": ');

    const { code, lines } = await w.check();
    assert.strictEqual(code, 1, lines.join('\n'));
    assert.ok(lines.some((line) => line.includes(`${list} does not parse`)), lines.join('\n'));

    jetpack.remove(list);
    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(sha)] });
  });

  test('a recorded commit this repo does not hold: the brand owes each note with a line, and one line says why', async () => {
    const w = world(['alpha']);
    w.commitNotes(LATER_STEP, STEP);
    const unrecorded = await w.check();
    jetpack.write(w.recordFile, { alpha: { commit: '1234567890'.repeat(4), why: 'looked through' } });

    const checked = await w.check();

    assert.strictEqual(checked.code, 1);
    assert.deepStrictEqual(owedIn(checked), [titled(STEP), titled(LATER_STEP)]);
    const why = checked.lines.filter((line) => !unrecorded.lines.includes(line));
    assert.strictEqual(why.length, 1, checked.lines.join('\n'));
    assert.match(why[0], /alpha/);
  });

  test('a brand that runs another omega than this checkout: which one stands behind its folder', async () => {
    const w = world();
    const copy = copyOfOmega(w);
    jetpack.remove(path.join(w.brand('alpha'), 'node_modules', MANAGER));
    w.hold('alpha', { [`node_modules/${MANAGER}/package.json`]: JSON.stringify({ name: MANAGER, version: '0.9.1' }) });
    linkTo(w.brand('beta'), copy);
    w.commitNotes(STEP);

    const said = (await w.check()).lines.join('\n');

    assert.ok(said.includes(`${w.brand('alpha')} (omega 0.9.1 from npm)`), said);
    assert.ok(said.includes(`${w.brand('beta')} (omega from ${copy})`), said);
  });

  test('no call of the check changes a file of a brand', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n', 'src/new.js': 'getApiUrl();\n' });
    w.commitNotes(API);
    const before = snapshot(w.brand('alpha'));

    for (const argv of [[], ['--leave', 'alpha', 'waits for its next release'], [], ['--done', 'alpha', 'no old name'], []]) {
      await w.check(...argv);
      assert.deepStrictEqual(snapshot(w.brand('alpha')), before, argv.join(' '));
    }
  });
});

// ─── The settings ────────────────────────────────────────────────────────────

describe('brand-check: the hook', () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(ROOT, '.workkit', 'settings.json'), 'utf8'));

  test('workkit runs the check after each commit, on a developer\'s machine alone', () => {
    assert.deepStrictEqual(hooks.afterCommit, [{ command: 'node scripts/brand-check.js', local: true }]);
  });

  test('the script ends its process with the answer of the run', () => {
    const w = world(['alpha']);
    // The script finds omega from its own folder, so it runs as a copy in the case's repo, on the real packages
    jetpack.copy(path.join(ROOT, 'scripts', 'brand-check.js'), path.join(w.omega, 'scripts', 'brand-check.js'));
    jetpack.remove(path.join(w.omega, 'packages'));
    for (const folder of ['packages', 'node_modules']) fs.symlinkSync(path.join(ROOT, folder), path.join(w.omega, folder), 'junction');
    jetpack.write(path.join(w.omega, REGISTER), register([STEP, OLD]));
    git(w.omega, 'commit', '-qm', 'change', REGISTER);
    const ended = (...argv) => run(process.execPath, ['scripts/brand-check.js', ...argv], { cwd: w.omega, env: w.env }).status;

    assert.strictEqual(ended(), 1);
    ended('--done', 'alpha', 'deployed the backend');
    assert.strictEqual(ended(), 0);
  });
});
