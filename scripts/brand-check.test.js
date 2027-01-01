/**
 * brand-check.js tests: after a commit of omega, every brand on the machine's list is asked for
 * what the commit changed: its notes, its parts, its gone words and a build. The run stays red
 * while one is open. Every run has an omega repo, brands and a machine list of its own in a
 * scratch folder. The real docs/shared/breaking-changes.md is only read, for each note's line.
 *
 * Run: npm test -- scripts/brand-check.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, seeded, run, ownEnv, withEnv, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const buildCommand = require('../packages/manager/src/commands/build.js');
const { registerNotes } = require('../packages/manager/src/lib/breaking-changes.js');
const { stageTargets, runFanout } = require('../packages/manager/test/lib/fanout-walk.js');
const { snapshot } = require('../packages/manager/test/lib/tree-snapshot.js');
const { FIELD, git, commitIn, newRepo, omegaValues } = require('./brand-check-fixtures.js');
const { lookOf, linesWith, brandCheck } = require('./brand-check.js');

const ROOT = path.join(__dirname, '..');
const REGISTER = 'docs/shared/breaking-changes.md';
const MANAGER = '@omega.js/manager';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const OLD = { date: '2026-11-02', title: 'an older shape', look: null };
const API = { date: '2027-01-05', title: 'the API has one address', look: '- Look for: `getApiUrl`.' };
const SITE = { date: '2027-01-06', title: 'the website has one address', look: '- Look for: `getWebsiteUrl`.' };
const STEP = { date: '2027-01-07', title: 'the backend goes first', look: '- Look for: by hand, every brand that deploys.' };
const LATER_STEP = { date: '2027-01-08', title: 'the push key is made anew', look: '- Look for: by hand, every brand with an app.' };

const titled = (note) => `${note.date}: ${note.title}`;

function register(notes) {
  const sections = notes.map(({ look, body = '- By hand, for code of your own: change it.', ...note }) => [
    `## ${titled(note)} ([#1](https://example.com/issues/1))`, ...(look ? [look] : []), body,
  ].join('\n\n'));
  return ['# Breaking changes', 'How to read it.', ...sections].join('\n\n').concat('\n');
}

const noteWith = (look) => registerNotes(register([{ ...API, look }]))[0];

// omega's repo, its register one old section with no line, and two brands that hold no old name.
const seedWorld = seeded((dir) => {
  newRepo(path.join(dir, 'omega'), {
    'package.json': JSON.stringify({ name: 'omega' }),
    '.gitignore': '.omega/\n',
    ...omegaValues(),
    'packages/manager/package.json': JSON.stringify({ name: MANAGER, version: '1.2.3' }),
    [REGISTER]: register([OLD]),
  });
  for (const id of ['alpha', 'beta']) {
    newRepo(path.join(dir, 'brands', id), {
      'package.json': JSON.stringify({ name: id, private: true, devDependencies: { [MANAGER]: '*' } }),
      '.gitignore': 'node_modules/\n.env\nbuild/\nlogs/\n',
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

// Puts a released manager where the brand's link was, as `npm install` leaves it.
function installFromNpm(w, id, version) {
  jetpack.remove(path.join(w.brand(id), 'node_modules', MANAGER));
  w.hold(id, { [`node_modules/${MANAGER}/package.json`]: JSON.stringify({ name: MANAGER, version }) });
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
    // The brand's targets, by name, with the files it holds beside them; all of it committed
    give(id, targets, files = {}) {
      stageTargets(brand(id), Object.fromEntries(Object.entries(targets).map(([name, type]) => [name, { type }])));
      commitIn(brand(id), files);
    },
    // Each brand was last done at this commit
    doneAt: (commit) => jetpack.write(recordFile, Object.fromEntries(ids.map((id) => [id, { commit, why: 'looked through' }]))),
    // What `omega build` leaves at the brand's root, its log
    build: (t, id, seams) => runFanout(t, buildCommand, brand(id), {}, seams),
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

// The places a look at one brand names, `  <file>:<line>: <text>` each.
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

  test('the real register: each dated section opens with a line of one of the four forms', () => {
    const without = realNotes().filter((note) => lookOf(note) === null);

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

    const searched = trackedFiles(ROOT, [':(glob)brands/*/package.json']).map(path.dirname)
      .map((brand) => ({ brand, ...linesWith(path.join(ROOT, brand), texts, process.env) }));

    assert.deepStrictEqual(searched.filter(({ found, failure }) => found.length > 0 || failure !== null), []);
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

  test('a step for one kind of target is owed by the brands that have one, and any other words by every brand', async () => {
    const words = {
      'every brand with a backend': ['api', 'untyped'],
      'every brand with a website whose pages sell': ['site', 'untyped'],
      'every brand with a backend, a desktop app or an extension': ['api', 'app', 'untyped'],
      'every brand with a desktop app, or with a script of its own': ['api', 'app', 'site', 'untyped'],
      'every brand that sells through Stripe': ['api', 'app', 'site', 'untyped'],
    };
    const targets = { site: { web: 'web' }, api: { backend: 'backend' }, app: { desktop: 'desktop' }, untyped: {} };
    const w = world(['alpha']);
    for (const [id, made] of Object.entries(targets)) {
      fs.cpSync(w.brand('alpha'), w.brand(id), { recursive: true, verbatimSymlinks: true });
      w.give(id, made, id === 'untyped' ? { 'targets/backend/package.json': '{}' } : {});
    }
    w.list(Object.fromEntries(Object.keys(targets).map((id) => [id, w.brand(id)])));

    for (const [asked, brands] of Object.entries(words)) {
      w.commitNotes({ ...STEP, look: `- Look for: by hand, ${asked}.` });

      const { lines } = await w.check();

      assert.deepStrictEqual(Object.keys(targets).filter((id) => lines.some((line) => line.startsWith(`${id}: `) && line.includes('1 note by hand'))).sort(), brands, asked);
    }
  });

  test('a note that is written and not committed is not owed', async () => {
    const w = world(['alpha']);
    jetpack.write(path.join(w.omega, REGISTER), register([STEP, OLD]));

    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(git(w.omega, 'rev-parse', 'HEAD'))] });
  });
});

// ─── The search ──────────────────────────────────────────────────────────────

describe('brand-check: the search', () => {
  const placesOf = (w, ...texts) => {
    const { found, failure } = linesWith(w.brand('alpha'), texts, w.env);
    assert.strictEqual(failure, null);
    return found.sort((a, b) => a.file.localeCompare(b.file));
  };

  test('an old name in a tracked file and in a file git does not know yet: both places, with their lines', () => {
    const w = world(['alpha']);
    w.hold('alpha', {
      'src/app.js': 'start();\n  const api = getApiUrl();\n',
      'src/new.js': 'one();\ntwo();\nopen(getWebsiteUrl());\n',
    });

    assert.deepStrictEqual(placesOf(w, 'getApiUrl', 'getWebsiteUrl'), [
      { file: 'src/app.js', line: 2, text: '  const api = getApiUrl();' },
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

    const checked = await w.check('alpha');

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

    const [place] = placeLines(await w.check('alpha'));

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
    assert.deepStrictEqual(Object.keys(w.record()), ['beta']);
    assert.strictEqual(w.record().beta.commit, sha);
    assert.deepStrictEqual(placeLines(await w.check('alpha')), ['  src/app.js:2: const api = getApiUrl();']);
  });

  test('a red run ends on the next steps: the look at one brand first, the notes file and the two calls that close a brand', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    w.commitNotes(API);

    const { lines } = await w.check();

    const [first, ...steps] = lines.slice(lines.indexOf(titled(API)) + 1);
    assert.match(first, /node scripts\/brand-check\.js <brand>$/);
    for (const named of [REGISTER, '--done', '--leave']) assert.ok(steps.join('\n').includes(named), `${named} in: ${steps.join('\n')}`);
  });

  test('two open brands: one line each with its counts, and a note that both owe once', async () => {
    const SELLS = { ...API, look: '- Look for: `getApiUrl`; by hand, every brand that sells.' };
    const w = world();
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\ngetApiUrl();\n' });
    w.commitNotes(STEP, SELLS);

    const checked = await w.check();

    assert.deepStrictEqual(checked.lines.filter((line) => /^(?:alpha|beta): /.test(line)), [
      `alpha: ${w.brand('alpha')}: 2 places, 2 notes by hand`, `beta: ${w.brand('beta')}: 2 notes by hand`,
    ]);
    assert.deepStrictEqual(owedIn(checked), [titled(SELLS), titled(STEP)]);
    assert.deepStrictEqual(placeLines(checked), [], 'a place is shown by the look at its brand');
  });

  test('a look at one brand: it whole, its own exit code, and no line of another brand', async () => {
    const w = world();
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    const sha = w.commitNotes(API);

    const alpha = await w.check('alpha');
    assert.strictEqual(alpha.code, 1);
    assert.deepStrictEqual(placeLines(alpha), ['  src/app.js:1: getApiUrl();']);
    assert.deepStrictEqual(owedIn(alpha), [titled(API)]);
    assert.ok(alpha.lines.some((line) => line.endsWith('--done alpha "<what was done>"')), alpha.lines.join('\n'));
    assert.deepStrictEqual(alpha.lines.filter((line) => line.includes('beta')), []);

    assert.strictEqual((await w.check('beta')).code, 0, 'the open alpha is no matter of beta');
    assert.deepStrictEqual(w.record(), { beta: { commit: sha } }, 'a brand that is done is written down');
    assert.strictEqual((await w.check('beta')).code, 0, 'and one that owes nothing is right');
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
    const askedOf = async () => {
      const { code, lines } = await w.check();
      return { code, asked: lines.filter((line) => line.endsWith(': 1 note by hand')).length };
    };

    assert.ok((await w.check('alpha')).lines.includes(`  by hand, every brand that deploys: ${titled(STEP)}`));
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

    assert.strictEqual((await w.check()).code, 1);
    const looked = await w.check('alpha');
    assert.strictEqual(looked.code, 1);
    assert.deepStrictEqual(placeLines(looked), ['  src/app.js:1: getApiUrl();', '  src/app.js:2: getWebsiteUrl();']);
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
    assert.ok(asked.lines.includes(`alpha: ${w.brand('alpha')}: 1 place, 1 note by hand`), asked.lines.join('\n'));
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
      'alpha waits with no words': ['--later', 'alpha'],
      'a taking back with words': ['--now', 'alpha', 'the relaunch is over'],
      'alpha is taken back and does not wait': ['--now', 'alpha'],
      'alpha and beta in one call': ['--done', 'alpha', 'moved it', '--done', 'beta', 'moved it'],
      'a look at gamma': ['gamma'],
      'a look at alpha and beta': ['alpha', 'beta'],
      'a call that is none': ['--look', 'alpha'],
    };

    for (const [what, argv] of Object.entries(refused)) {
      const { code, lines } = await w.check(...argv);
      assert.strictEqual(code, 1, what);
      assert.match(lines.join('\n'), what.startsWith('a ') ? /takes|is no brand/ : new RegExp(argv[1]), what);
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

    const run = await w.check('alpha');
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
    installFromNpm(w, 'alpha', '0.9.1');
    linkTo(w.brand('beta'), copy);
    w.commitNotes(STEP);

    const said = (await w.check()).lines.join('\n');

    assert.ok(said.includes(`${w.brand('alpha')} (omega 0.9.1 from npm)`), said);
    assert.ok(said.includes(`${w.brand('beta')} (omega from ${copy})`), said);
  });

});

// ─── The build ───────────────────────────────────────────────────────────────

// A file of omega that every brand receives and that is no part of its own
const ENGINE = 'packages/web/src/engine.js';
const ROUTE = 'packages/backend/src/omega/routes/user/orders/get.js';
const handler = (value) => `module.exports = () => ${value};\n`;

// Files of a brand's website: one that calls the route, and a page
const ORDERS = 'targets/web/src/assets/js/pages/orders.js';
const PAGE = 'targets/web/src/pages/index.html';
const CALLS_ROUTE = { [ORDERS]: "start();\nawait omega.request('/omega/user/orders');\n" };
const usesRoute = `  ${ORDERS}:2: uses route user/orders, changed in ${ROUTE}`;

const buildLine = (w, id, targets) => `cd ${w.brand(id)} && npx omega build --target=${targets} --cached-only`;

// The build commands a red run ends on.
function commandsIn({ lines }) {
  const at = lines.indexOf('Build these, one after the other:');
  return at < 0 ? [] : lines.slice(at + 1).map((line) => line.trim()).filter((line) => line.startsWith('cd '));
}

describe('brand-check: the build', () => {
  test('a commit that ships, and a brand with a website that was not built: red, with the command that builds it', async () => {
    const w = world(['alpha']);
    w.give('alpha', { desktop: 'desktop', web: 'web' });
    w.commit({ [ENGINE]: 'start();\n' });

    const checked = await w.check();

    assert.strictEqual(checked.code, 1);
    assert.ok(checked.lines.includes(`alpha: ${w.brand('alpha')}: build: never built`), checked.lines.join('\n'));
    assert.deepStrictEqual(commandsIn(checked), [buildLine(w, 'alpha', 'web,desktop')]);
    const looked = await w.check('alpha');
    assert.ok(looked.lines.includes('  build: never built'), looked.lines.join('\n'));
    assert.deepStrictEqual(commandsIn(looked), [buildLine(w, 'alpha', 'web,desktop')]);
  });

  test('a green build after the commit: the brand is recorded, and the run is green', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' });
    const sha = w.commit({ [ENGINE]: 'start();\n' });
    await w.build(t, 'alpha');

    const { code, lines } = await w.check();

    assert.strictEqual(code, 0, lines.join('\n'));
    assert.strictEqual(w.record().alpha.commit, sha);
  });

  test('a commit of docs alone after a green build asks for no build', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' });
    w.commit({ [ENGINE]: 'start();\n' });
    assert.strictEqual((await w.check()).code, 1, 'the commit before it ships, and asks for one');
    await w.build(t, 'alpha');
    await w.check();
    // With its log gone, a build that is asked for would be missing
    jetpack.remove(path.join(w.brand('alpha'), 'logs'));
    const sha = w.commit({ 'docs/web/index.md': '# Web\n' });

    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(sha)] });
  });

  test('a custom target is not in the command, and its failure in the log changes nothing', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web', api: 'custom' });
    w.commit({ [ENGINE]: 'start();\n' });

    assert.deepStrictEqual(commandsIn(await w.check()), [buildLine(w, 'alpha', 'web')]);

    await w.build(t, 'alpha', { fail: ['api'] });
    const { code, lines } = await w.check();
    assert.strictEqual(code, 0, lines.join('\n'));
  });

  test('a target with a type omega has no framework for is asked for nothing', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web', phone: 'mobile' });
    w.commit({ [ENGINE]: 'start();\n' });

    assert.deepStrictEqual(commandsIn(await w.check()), [buildLine(w, 'alpha', 'web')]);

    await w.build(t, 'alpha');
    const { code, lines } = await w.check();
    assert.strictEqual(code, 0, lines.join('\n'));
  });

  test('a target nobody knows the type of keeps its brand open, with the reason, though all else was built', async (t) => {
    const CONFIG = 'config/omega.json5';
    const configs = {
      'no type': ["{ targets: { web: { type: 'web' }, backend: {} } }", 'targets/backend has no type in config/omega.json5'],
      'a type that is none': ["{ targets: { web: { type: 'web' }, backend: { type: 'server' } } }", 'targets/backend has the type "server" in config/omega.json5, which omega does not know'],
      'a config that does not parse': ["{ targets: { web: { type: 'web' }", /^targets\/backend has no known type: .*omega\.json5.*JSON5/],
    };

    for (const [what, [config, reason]] of Object.entries(configs)) {
      const w = world(['alpha']);
      w.give('alpha', { web: 'web', backend: 'backend' }, { 'targets/backend/src/index.js': "fetch('/omega/user/orders');\n" });
      w.doneAt(w.commit({ [ROUTE]: handler(1) }));
      w.commit({ [ROUTE]: handler(2) });
      await w.build(t, 'alpha');
      commitIn(w.brand('alpha'), { [CONFIG]: config });
      const before = fs.readFileSync(w.recordFile, 'utf8');
      const says = (line, prefix, suffix = '') => (typeof reason === 'string'
        ? line.includes(`${prefix}${reason}${suffix}`)
        : line.startsWith(prefix) && reason.test(line.slice(prefix.length)));

      const run = await w.check();
      assert.strictEqual(run.code, 1, what);
      assert.strictEqual(run.lines.filter((line) => says(line, `alpha: ${w.brand('alpha')}: `)).length, 1, `${what}: ${run.lines.join('\n')}`);
      const looked = await w.check('alpha');
      assert.ok(looked.lines.some((line) => says(line, '  ')), `${what}: ${looked.lines.join('\n')}`);
      const refused = await w.check('--done', 'alpha', 'looked through');
      assert.strictEqual(refused.code, 1, what);
      assert.ok(says(refused.lines[0], 'alpha is not done: '), `${what}: ${refused.lines.join('\n')}`);
      assert.strictEqual(fs.readFileSync(w.recordFile, 'utf8'), before, what);
    }
  });

  test('older code of omega that no longer loads: the brand is open with the values nobody compared, and --leave and --done go on', async (t) => {
    const UNCOMPARED = 'the defaults, the commands and the fields of the account were not compared';
    const w = world(['alpha', 'beta']);
    w.give('alpha', { web: 'web' }, CALLS_ROUTE);
    w.give('beta', { web: 'web' });
    const before = w.commit({ [ROUTE]: handler(1), 'packages/config/src/defaults.js': "require('a-package-that-is-gone');\n" });
    w.doneAt(before);
    const sha = w.commit({ [ROUTE]: handler(2), ...omegaValues() });
    for (const id of ['alpha', 'beta']) await w.build(t, id);
    const isUncompared = (line, prefix) => line.startsWith(`${prefix}${UNCOMPARED}: `) && line.includes('a-package-that-is-gone');

    const looked = await w.check('alpha');
    assert.ok(looked.lines.some((line) => isUncompared(line, '  ')), looked.lines.join('\n'));
    assert.deepStrictEqual(placeLines(looked), [usesRoute], 'all else is looked at');

    const left = await w.check('--leave', 'alpha', 'waits for its next release');
    assert.deepStrictEqual(w.record().alpha.left, { commit: sha, why: 'waits for its next release' });
    assert.strictEqual(left.code, 1, 'nothing else stands in beta, and it is open');
    assert.ok(left.lines.some((line) => isUncompared(line, `beta: ${w.brand('beta')}: `)), left.lines.join('\n'));
    assert.strictEqual(w.record().beta.commit, before);

    const done = await w.check('--done', 'beta', 'looked through');
    assert.strictEqual(done.code, 0, done.lines.join('\n'));
    assert.ok(done.lines.includes(`  ${UNCOMPARED}`), done.lines.join('\n'));
    assert.deepStrictEqual(w.record().beta, { commit: sha, why: 'looked through' });
  });

  test('the checked commit\'s own code does not load: the run stops with the words of that fault', async () => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' });
    w.doneAt(git(w.omega, 'rev-parse', 'HEAD'));
    w.commit({ 'packages/config/src/defaults.js': "require('a-package-that-is-gone');\n" });

    await assert.rejects(w.check(), /packages\/config\/src\/index\.js of [0-9a-f]{7} does not load: Cannot find module 'a-package-that-is-gone'/);
  });

  test('--done with no green build is refused with the command and leaves the record, and after a green one it closes the brand', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, CALLS_ROUTE);
    w.doneAt(w.commit({ [ROUTE]: handler(1) }));
    const sha = w.commit({ [ROUTE]: handler(2) });
    const before = fs.readFileSync(w.recordFile, 'utf8');

    const refused = await w.check('--done', 'alpha', 'looked at the orders page');
    assert.strictEqual(refused.code, 1);
    assert.ok(refused.lines.includes(`alpha is not done: never built. Build it: ${buildLine(w, 'alpha', 'web')}`), refused.lines.join('\n'));
    assert.strictEqual(fs.readFileSync(w.recordFile, 'utf8'), before);

    await w.build(t, 'alpha');
    const closed = await w.check('--done', 'alpha', 'looked at the orders page');
    assert.strictEqual(closed.code, 0, closed.lines.join('\n'));
    assert.deepStrictEqual(w.record(), { alpha: { commit: sha, why: 'looked at the orders page' } });
  });

  test('a brand that runs an omega from npm: no build is asked for, and --done is refused with the two ways out', async () => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' });
    w.doneAt(git(w.omega, 'rev-parse', 'HEAD'));
    installFromNpm(w, 'alpha', '0.9.1');
    w.commit({ [ENGINE]: 'start();\n', [REGISTER]: register([STEP, OLD]) });
    const before = fs.readFileSync(w.recordFile, 'utf8');

    for (const checked of [await w.check(), await w.check('alpha')]) {
      assert.strictEqual(checked.code, 1);
      assert.deepStrictEqual([...commandsIn(checked), ...checked.lines.filter((line) => line.includes('never built'))], []);
    }

    const refused = await w.check('--done', 'alpha', 'deployed the backend');
    assert.strictEqual(refused.code, 1);
    const [why = ''] = refused.lines.filter((line) => line.startsWith('alpha runs '));
    assert.match(why, /omega 0\.9\.1 from npm\)?, so a build proves nothing here\. Link it with "npx omega i local", or leave it out\.$/, refused.lines.join('\n'));
    assert.strictEqual(fs.readFileSync(w.recordFile, 'utf8'), before);
  });
});

// ─── A brand that waits ──────────────────────────────────────────────────────

const WHY = 'no part of the relaunch';

describe('brand-check: a brand that waits', () => {
  test('one with an old name and no build: the run is green and names it in its last line alone, after a later commit too', async () => {
    const w = world();
    w.give('beta', { web: 'web' }, { 'src/app.js': 'getApiUrl();\ngetWebsiteUrl();\n' });
    w.commit({ [ENGINE]: 'start();\n', [REGISTER]: register([API, OLD]) });
    assert.strictEqual((await w.check()).code, 1, 'it is open before it waits');

    const told = await w.check('--later', 'beta', WHY);
    const same = await w.check();
    w.commit({ [ENGINE]: 'stop();\n', [REGISTER]: register([SITE, API, OLD]) });
    const after = await w.check();

    assert.match(told.lines[0], /^beta waits\b/);
    for (const { code, lines } of [told, same, after]) {
      assert.strictEqual(code, 0, lines.join('\n'));
      assert.strictEqual(lines.at(-1), 'Waiting: beta.');
      assert.ok(!lines.join('\n').includes(w.brand('beta')), lines.join('\n'));
    }
    assert.deepStrictEqual(w.record().beta, { later: WHY }, 'no run writes down that it is done');
  });

  test('--now: it is open again and owes each note since it was last done, one from before it waited too', async () => {
    const w = world();
    w.hold('beta', { 'src/app.js': 'getApiUrl();\ngetWebsiteUrl();\n' });
    w.doneAt(w.commitNotes(STEP));
    w.commitNotes(API, STEP);
    await w.check('--leave', 'beta', 'waits for its next release');
    const before = w.record().beta;
    await w.check('--later', 'beta', WHY);
    assert.deepStrictEqual(w.record().beta, { ...before, later: WHY });
    w.commitNotes(SITE, API, STEP);
    await w.check();

    const back = await w.check('--now', 'beta');

    assert.strictEqual(back.code, 1);
    assert.match(back.lines[0], /^beta is checked again\b/);
    assert.deepStrictEqual(owedIn(back), [titled(API), titled(SITE)]);
    assert.deepStrictEqual(back.lines.filter((line) => line.startsWith('Waiting: ')), []);
    assert.deepStrictEqual(w.record().beta, before);

    const again = await w.check('--now', 'beta');
    assert.strictEqual(again.code, 1);
    assert.deepStrictEqual(again.lines.map((line) => line.startsWith('beta does not wait')), [true], again.lines.join('\n'));
  });

  test('one that waits and one that is open: the counts and the list of builds hold the open one alone', async () => {
    const w = world();
    for (const id of ['alpha', 'beta']) w.give(id, { web: 'web' });
    await w.check('--later', 'beta', WHY);
    const sha = w.commit({ [ENGINE]: 'start();\n' });

    const checked = await w.check();

    assert.strictEqual(checked.code, 1);
    assert.strictEqual(checked.lines[0], `1 of 1 brands are open at ${sha.slice(0, 7)}.`);
    assert.deepStrictEqual(commandsIn(checked), [buildLine(w, 'alpha', 'web')]);
    assert.strictEqual(checked.lines.at(-1), 'Waiting: beta.');
  });

  test('a look at it by name: it whole behind its reason, right, and never written down as done', async () => {
    const w = world();
    w.hold('beta', { 'src/app.js': 'getApiUrl();\n' });
    w.commitNotes(API);
    await w.check('--later', 'beta', WHY);

    const looked = await w.check('beta');
    assert.strictEqual(looked.code, 0);
    assert.strictEqual(looked.lines[0], `Waiting: beta, 1 notes behind: ${WHY}`);
    assert.deepStrictEqual(owedIn(looked), [titled(API)]);
    assert.deepStrictEqual(placeLines(looked), ['  src/app.js:1: getApiUrl();']);

    w.hold('beta', { 'src/app.js': 'start();\n' });
    const settled = await w.check('beta');
    assert.strictEqual(settled.code, 0);
    assert.strictEqual(settled.lines[0], looked.lines[0]);
    assert.deepStrictEqual(w.record().beta, { later: WHY });
  });

  test('--done closes it as ever, and it goes on waiting', async () => {
    const w = world(['alpha']);
    w.hold('alpha', { 'src/app.js': 'getApiUrl();\n' });
    const sha = w.commitNotes(API);
    await w.check('--later', 'alpha', WHY);

    const closed = await w.check('--done', 'alpha', 'looked through');

    assert.strictEqual(closed.code, 0);
    assert.strictEqual(closed.lines[0], `alpha is done at ${sha.slice(0, 7)}. That closes:`);
    assert.strictEqual(closed.lines.at(-1), 'Waiting: alpha.');
    assert.deepStrictEqual(w.record(), { alpha: { commit: sha, why: 'looked through', later: WHY } });
    assert.deepStrictEqual(await w.check('alpha'), {
      code: 0, lines: [`Waiting: alpha, 0 notes behind: ${WHY}`, `alpha has nothing to change for ${sha.slice(0, 7)}.`],
    });
  });

  test('every brand waits: the run is green, one line names them, and git is asked nothing about them', async () => {
    const w = world();
    for (const id of ['alpha', 'beta']) await w.check('--later', id, WHY);
    // A commit this repo does not hold is told of each brand that is checked
    jetpack.write(w.recordFile, Object.fromEntries(['alpha', 'beta'].map((id) => [id, { ...w.record()[id], commit: 'a'.repeat(40) }])));
    const sha = w.commitNotes(API);
    const trace = path.join(w.dir, 'git.trace');
    Object.assign(w.env, { GIT_TRACE2_EVENT: trace });

    assert.deepStrictEqual(await w.check(), { code: 0, lines: [nothingFor(sha), 'Waiting: alpha, beta.'] });

    const calls = fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).flatMap(({ argv = [] }) => argv);
    assert.ok(calls.includes(w.omega), 'git writes down each folder it is asked in');
    for (const id of ['alpha', 'beta']) assert.ok(!calls.includes(w.brand(id)), id);
  });
});

// ─── The parts ───────────────────────────────────────────────────────────────

describe('brand-check: the parts a commit changed', () => {
  test('a changed route: the page that calls it is named with its line, and a brand that does not call it closes by its build alone', async (t) => {
    const w = world();
    w.give('alpha', { web: 'web' }, CALLS_ROUTE);
    w.give('beta', { web: 'web' });
    const before = w.commit({ [ROUTE]: handler(1) });
    w.doneAt(before);
    const sha = w.commit({ [ROUTE]: handler(2) });
    for (const id of ['alpha', 'beta']) await w.build(t, id);

    const checked = await w.check();

    assert.strictEqual(checked.code, 1);
    assert.ok(checked.lines.includes(`alpha: ${w.brand('alpha')}: 1 use`), checked.lines.join('\n'));
    assert.deepStrictEqual(placeLines(await w.check('alpha')), [usesRoute]);
    assert.deepStrictEqual([w.record().alpha.commit, w.record().beta.commit], [before, sha]);
  });

  test('a route that changed in more than three of its files: three are named, and how many more', async (t) => {
    const files = ['a', 'b', 'c', 'd'].map((name) => ROUTE.replace('get.js', `lib/${name}.js`));
    const all = (value) => Object.fromEntries([ROUTE, ...files].map((file) => [file, handler(value)]));
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, CALLS_ROUTE);
    w.doneAt(w.commit(all(1)));
    w.commit(all(2));
    await w.build(t, 'alpha');

    const [named, ...more] = placeLines(await w.check('alpha'));

    assert.deepStrictEqual(more, []);
    assert.match(named, /: uses route user\/orders, changed in \S+, \S+, \S+ and 2 more$/);
  });

  test('a changed route, called by the code a company shares with its brands: named in the repo that holds it', async (t) => {
    const SHARED = 'company/targets/backend/src/routes/articles/get.js';
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, { [SHARED]: "fetch('/omega/user/orders');\nomega.auth.getUser();\n" });
    w.doneAt(w.commit({ [ROUTE]: handler(1), 'packages/client/src/modules/auth.js': 'export class Auth { getUser() { return 1; } }\n' }));
    w.commit({ [ROUTE]: handler(2), 'packages/client/src/modules/auth.js': 'export class Auth { getUser() { return 2; } }\n' });
    await w.build(t, 'alpha');

    const looked = await w.check('alpha');

    assert.strictEqual(looked.code, 1);
    assert.deepStrictEqual(placeLines(looked), [`  ${SHARED}:1: uses route user/orders, changed in ${ROUTE}`], 'a backend calls no getUser() of a website');
  });

  test('a changed page of omega\'s: the brand page at its address is named, wherever it lies', async (t) => {
    const DEFAULT = 'packages/web/defaults/pages/legal/terms.md';
    const page = (text) => `---\npermalink: /terms\n---\n${text}\n`;
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, { 'targets/web/src/pages/our-terms.md': page('Ours'), 'targets/web/src/pages/legal/terms.md': '# Another page\n' });
    w.doneAt(w.commit({ [DEFAULT]: page('One') }));
    w.commit({ [DEFAULT]: page('Two') });
    await w.build(t, 'alpha');

    assert.deepStrictEqual(placeLines(await w.check('alpha')), [`  targets/web/src/pages/our-terms.md:1: uses page /terms, changed in ${DEFAULT}`]);
  });

  test('a command and a field of the account that are gone: a script of a package.json and a line of a target are named', async (t) => {
    const values = (commands, fields) => omegaValues({ commands, fields: { auth: { uid: FIELD }, affiliate: fields } });
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, {
      'tools/package.json': '{ "scripts": {\n"wash": "omega purge",\n"dry": "omega purge-all" } }\n',
      [ORDERS]: "run('omega purge');\nread(account.affiliate.referrer);\n",
    });
    w.doneAt(w.commit(values(['build', 'purge'], { referrer: FIELD })));
    w.commit(values(['build'], { source: FIELD }));
    await w.build(t, 'alpha');

    assert.deepStrictEqual(placeLines(await w.check('alpha')), [
      `  ${ORDERS}:2: uses field affiliate.referrer, changed in packages/account/src/schema.js`,
      '  tools/package.json:2: uses command purge, changed in packages/devkit/src/verbs.js',
    ].sort());
  });

  test('what a brand holds beside its targets, a theme and a hook, and what its company shares: searched for each brand, one whose company brand is left out too', async (t) => {
    const SECTION = 'packages/web/themes/base/_sections/marketing/hero/section.html';
    const LAYOUT = '_layouts/frontend/core/base.html';
    const omega = (value) => ({
      [ROUTE]: handler(value), [SECTION]: `<p>${value}</p>\n`, [`packages/web/themes/classy/${LAYOUT}`]: `<p>${value}</p>\n`,
      'packages/client/src/modules/auth.js': `export class Auth { getUser() { return ${value}; } }\n`,
    });
    // The hook is no page's code, so its getUser() is no use of the website's
    const beside = (folder) => ({
      [`${folder}themes/acme/_layouts/page.html`]: '{% section "marketing/hero" %}\n',
      [`${folder}themes/classy/${LAYOUT}`]: '<main></main>\n',
      [`${folder}config/hooks/account/password.js`]: "await fetch('/omega/user/orders');\nomega.auth.getUser();\n",
    });
    const besideLines = (folder) => [
      `  ${folder}config/hooks/account/password.js:1: uses route user/orders, changed in ${ROUTE}`,
      `  ${folder}themes/acme/_layouts/page.html:1: uses section marketing/hero, changed in ${SECTION}`,
      `  ${folder}themes/classy/${LAYOUT}:1: uses file src/${LAYOUT}, changed in packages/web/themes/classy/${LAYOUT}`,
    ];
    const SHARED = 'targets/backend/src/routes/articles/get.js';
    const w = world();
    w.give('alpha', { web: 'web' }, { ...beside('company/'), [`company/${SHARED}`]: "fetch('/omega/user/orders');\ngetApiUrl();\n", 'company/README.md': 'getApiUrl();\n' });
    w.give('beta', { web: 'web', backend: 'backend' }, beside(''));
    for (const [id, company] of [['alpha', 'self'], ['beta', 'alpha']]) {
      const config = path.join(w.brand(id), 'config', 'omega.json5');
      jetpack.write(config, { ...jetpack.read(config, 'json'), company: { id: company } });
      commitIn(w.brand(id), {});
    }
    w.doneAt(w.commit(omega(1)));
    w.commit({ ...omega(2), [REGISTER]: register([API, OLD]) });
    for (const id of ['alpha', 'beta']) await w.build(t, id);
    await w.check('--leave', 'alpha', 'waits for its next release');

    const looked = await w.check('beta');

    const company = `${path.join(w.brand('alpha'), 'company')}/`;
    assert.deepStrictEqual(placeLines(looked), [
      ...besideLines(''), ...besideLines(company),
      `  ${company}${SHARED}:1: uses route user/orders, changed in ${ROUTE}`, `  ${company}${SHARED}:2: getApiUrl();`,
    ].sort());
    assert.strictEqual((await w.check()).code, 1, 'the company brand that is left out silences nobody');
  });

  test('a company whose shared code git cannot search: its brand is open, with the folder and git\'s own line', async () => {
    const w = world();
    w.give('beta', { backend: 'backend' });
    jetpack.write(path.join(w.brand('beta'), 'config', 'omega.json5'), { brand: { id: 'beta' }, company: { id: 'alpha' }, targets: { backend: { type: 'backend' } } });
    w.hold('alpha', { 'company/themes/acme/page.html': '<p></p>\n' });
    jetpack.remove(path.join(w.brand('alpha'), '.git'));
    w.commitNotes(API);

    const { code, lines } = await w.check('beta');

    assert.strictEqual(code, 1);
    assert.ok(lines.some((line) => line.startsWith(`beta: git could not search ${path.join(w.brand('alpha'), 'company')}: `) && /not a git repository/.test(line)), lines.join('\n'));
  });

  test('a changed file of a scaffold: the brand\'s own is named wherever it lies in the target', async () => {
    const PLACES = {
      'packages/desktop/src/defaults/gulpfile.js': 'targets/app/gulpfile.js',
      'packages/extension/src/defaults/config/messages.json': 'targets/browser/config/messages.json',
      'packages/backend/templates/firestore.indexes.json': 'targets/api/firestore.indexes.json',
      'packages/backend/templates/public/404.html': 'targets/api/src/public/404.html',
    };
    const files = (value) => Object.fromEntries(Object.keys(PLACES).map((file) => [file, `${value}\n`]));
    const w = world(['alpha']);
    w.give('alpha', { app: 'desktop', browser: 'extension', api: 'backend' }, Object.fromEntries(Object.values(PLACES).map((file) => [file, 'ours\n'])));
    w.doneAt(w.commit(files(1)));
    w.commit(files(2));

    const named = placeLines(await w.check('alpha'));

    assert.deepStrictEqual(named.map((line) => line.trim().split(':1: ')[0]), Object.values(PLACES).sort());
  });

  test('a changed function of the backend: a website\'s script that calls the same name is no use of it', async (t) => {
    const USAGE = 'packages/backend/src/omega/services/usage.js';
    const usage = (value) => `class Usage {\n  consume() { return ${value}; }\n}\nmodule.exports = Usage;\n`;
    const w = world(['alpha']);
    w.give('alpha', { web: 'web', backend: 'backend' }, {
      'targets/web/src/assets/js/pages/notes.js': "ctx.usage.consume('notes');\n",
      'targets/backend/src/routes/notes/get.js': "ctx.usage.consume('notes');\n",
    });
    w.doneAt(w.commit({ [USAGE]: usage(1) }));
    w.commit({ [USAGE]: usage(2) });
    await w.build(t, 'alpha');

    const named = placeLines(await w.check('alpha'));

    assert.strictEqual(named.length, 1, named.join('\n'));
    assert.match(named[0], /^ {2}targets\/backend\/src\/routes\/notes\/get\.js:1: uses function consume, changed in packages\/backend\/src\/omega\/services\/usage\.js$/);
  });

  test('a changed layout: a brand file at the same place is named', async (t) => {
    const BASE = '_layouts/frontend/core/base.html';
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, { [`targets/web/src/${BASE}`]: '<main></main>\n' });
    w.doneAt(w.commit({ [`packages/web/themes/base/${BASE}`]: '<main>1</main>\n' }));
    w.commit({ [`packages/web/themes/base/${BASE}`]: '<main>2</main>\n' });
    await w.build(t, 'alpha');

    const { code, lines } = await w.check('alpha');

    assert.strictEqual(code, 1);
    const named = lines.filter((line) => line.startsWith(`  targets/web/src/${BASE}`));
    assert.strictEqual(named.length, 1, lines.join('\n'));
    assert.ok(named[0].endsWith(`, changed in packages/web/themes/base/${BASE}`), named[0]);
  });

  test('a changed default: each brand with that kind of target is open and names both values, and no other brand', async (t) => {
    const prefetch = (value) => omegaValues({ defaults: { web: { reading: { prefetch: value } } } });
    const w = world();
    w.give('alpha', { web: 'web' });
    w.give('beta', { backend: 'backend' });
    const before = w.commit(prefetch(true));
    w.doneAt(before);
    const sha = w.commit(prefetch(false));
    for (const id of ['alpha', 'beta']) await w.build(t, id);

    const { code, lines } = await w.check();

    assert.strictEqual(code, 1);
    assert.ok(lines.includes(`alpha: ${w.brand('alpha')}: 1 default`), lines.join('\n'));
    assert.ok((await w.check('alpha')).lines.includes('  default reading.prefetch: true is false now'));
    assert.deepStrictEqual([w.record().alpha.commit, w.record().beta.commit], [before, sha]);
  });

  test('a brand that is left out, and a commit that changes a part it uses: green, and named as before', async () => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, { ...CALLS_ROUTE, 'src/app.js': 'getApiUrl();\n' });
    w.doneAt(w.commit({ [ROUTE]: handler(1) }));
    w.commit({ [ROUTE]: handler(2), [REGISTER]: register([API, OLD]) });
    const counted = `alpha: ${w.brand('alpha')}: 1 place, 1 use, build: never built`;
    assert.ok((await w.check()).lines.includes(counted), 'while it is not left out, the part counts');
    await w.check('--leave', 'alpha', 'waits for its next release');
    w.commit({ [ROUTE]: handler(3) });

    const { code, lines } = await w.check();

    assert.strictEqual(code, 0, lines.join('\n'));
    assert.deepStrictEqual(lines.filter((line) => line.includes('alpha')), ['Left out: alpha, 1 notes behind: waits for its next release']);
    const looked = await w.check('alpha');
    assert.strictEqual(looked.code, 0, 'a look at it reopens nothing');
    assert.ok(looked.lines.includes(usesRoute), looked.lines.join('\n'));
  });
});

// ─── The words that are gone ─────────────────────────────────────────────────

describe('brand-check: a word that is gone from omega', () => {
  const GLOWS = `  ${PAGE}:1: data-omega-glow is gone from omega`;

  test('a brand that holds it: the place is named, and the brand closes once it is changed and built', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, { [PAGE]: '<p data-omega-glow="on"></p>\n' });
    w.doneAt(w.commit({ [ENGINE]: "mark('data-omega-glow');\n" }));
    const sha = w.commit({ [ENGINE]: 'start();\n' });
    await w.build(t, 'alpha');

    const checked = await w.check('alpha');
    assert.strictEqual(checked.code, 1);
    assert.deepStrictEqual(placeLines(checked), [GLOWS]);

    w.hold('alpha', { [PAGE]: '<p></p>\n' });
    await w.build(t, 'alpha');
    const { code, lines } = await w.check();
    assert.strictEqual(code, 0, lines.join('\n'));
    assert.strictEqual(w.record().alpha.commit, sha);
  });

  test('omega.dom is gone: a brand with omega.domain holds nothing of it, and one with omega.dom does', async (t) => {
    const w = world();
    w.give('alpha', { web: 'web' }, { [ORDERS]: 'open(omega.domain);\n' });
    w.give('beta', { web: 'web' }, { [ORDERS]: 'open(omega.dom);\n' });
    const before = w.commit({ [ENGINE]: 'mark(omega.dom);\n' });
    w.doneAt(before);
    const sha = w.commit({ [ENGINE]: 'start();\n' });
    for (const id of ['alpha', 'beta']) await w.build(t, id);

    assert.ok((await w.check()).lines.includes(`beta: ${w.brand('beta')}: 1 gone word`));
    assert.deepStrictEqual(placeLines(await w.check('beta')), [`  ${ORDERS}:1: omega.dom is gone from omega`]);
    assert.deepStrictEqual([w.record().alpha.commit, w.record().beta.commit], [sha, before]);
  });

  test('a brand with no record and the tag v0.50.0: a word that is gone since then is named, and no changed part is', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, { ...CALLS_ROUTE, [PAGE]: '<p data-omega-glow="on"></p>\n' });
    w.commit({ [ENGINE]: "mark('data-omega-glow');\n", [ROUTE]: handler(1) });
    git(w.omega, 'tag', 'v0.50.0');
    w.commit({ [ENGINE]: 'start();\n', [ROUTE]: handler(2) });
    await w.build(t, 'alpha');

    const checked = await w.check('alpha');

    assert.strictEqual(checked.code, 1);
    assert.deepStrictEqual(placeLines(checked), [GLOWS]);
  });

  test('no call of the check changes a file of the brand, with an old name, a part, a gone word and a build to find', async (t) => {
    const w = world(['alpha']);
    w.give('alpha', { web: 'web' }, { ...CALLS_ROUTE, [PAGE]: '<p data-omega-glow="on"></p>\n' });
    // Git does not know this file yet
    w.hold('alpha', { 'src/new.js': 'getApiUrl();\n' });
    w.doneAt(w.commit({ [ENGINE]: "mark('data-omega-glow');\n", [ROUTE]: handler(1) }));
    w.commit({ [ENGINE]: 'start();\n', [ROUTE]: handler(2), [REGISTER]: register([API, OLD]) });
    const leavesAlone = async (...calls) => {
      const before = snapshot(w.brand('alpha'));
      for (const argv of calls) {
        await w.check(...argv);
        assert.deepStrictEqual(snapshot(w.brand('alpha')), before, argv.join(' '));
      }
    };

    assert.deepStrictEqual(placeLines(await w.check('alpha')), [GLOWS, usesRoute, '  src/new.js:1: getApiUrl();'].sort(), 'the run finds all three');
    await leavesAlone([], ['alpha'], ['--done', 'alpha', 'changed by hand'], ['--leave', 'alpha', 'waits for its next release'], []);
    await w.build(t, 'alpha');
    await leavesAlone([], ['--done', 'alpha', 'changed by hand'], []);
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
    // The script finds omega from its own folder, so it runs as a copy in the case's repo, beside the
    // scripts it loads and on the real packages
    jetpack.copy(path.join(ROOT, 'scripts'), path.join(w.omega, 'scripts'), { matching: ['./*.js', '!./*.test.js'] });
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
