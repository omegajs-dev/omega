/**
 * changed-parts.js tests: what a range of omega's commits changed for the brands: the parts, each
 * with what a brand writes to use it, the words that are gone, and when something shipped.
 *
 * Every case has an omega repo of its own in a scratch folder.
 *
 * Run: npm test -- scripts/changed-parts.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, seeded, ownEnv, trackedFiles } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');
const fs = require('node:fs');
const path = require('node:path');

const { FIELD, git, commitIn, newRepo, omegaValues } = require('./brand-check-fixtures.js');
const { PARTS, SURFACES, HOLDINGS, DOOR_PACKAGES, doorsOf, lastShipped, goneWords, changedParts, changedValues } = require('./changed-parts.js');

const ROOT = path.join(__dirname, '..');
const REGISTER = 'docs/shared/breaking-changes.md';
const TRAY = 'packages/desktop/src/lib/tray.js';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const seedOmega = seeded((dir) => newRepo(dir, {
  'package.json': { name: 'omega' }, '.gitignore': '.omega/\n', [REGISTER]: '# Breaking changes\n', ...omegaValues(),
}));

/** An omega repo with one commit per set of files; answers its folder and those commits. */
function omegaWith(...changes) {
  const root = mkTmp('omega-changed-parts-');
  seedOmega(root);
  return { root, commits: changes.map((files) => commitIn(root, files)) };
}

/** What `read` finds between two sets of files, the second written over the first. */
function partsBetween(before, after, read = changedParts) {
  const { root, commits: [from, to] } = omegaWith(before, after);
  return read(root, from, to, ownEnv());
}

/** The package.json of one of omega's packages, with the names it gives a brand to import. */
const doorMap = (name, doors) => ({ [`packages/${name}/package.json`]: { name: `@omega.js/${name}`, exports: doors } });

/** Of a brand's lines, those that use one of the parts of a kind: a line does when it holds a text of the part. */
const usesOf = (parts, kind, lines) => lines.filter((line) => parts.some((part) => part.kind === kind && part.texts.some((text) => line.includes(text))));

const namesOf = (parts, kind) => parts.filter((part) => part.kind === kind).map(({ name }) => name).sort();

// ─── The parts ───────────────────────────────────────────────────────────────

describe('changed-parts: a part by its place in omega', () => {
  // A line of a brand that uses the part, beside the part's own file and name
  const NAMED = [
    { kind: 'route', name: /^user\/orders$/, file: 'packages/backend/src/omega/routes/user/orders/get.js', line: "await omega.request('/omega/user/orders');" },
    { kind: 'route', name: /^payments\/portal$/, file: 'packages/backend/src/omega/schemas/payments/portal/post.js', line: 'fetch(`${api}/omega/payments/portal`);' },
    { kind: 'section', name: /^marketing\/hero$/, file: 'packages/web/themes/base/_sections/marketing/hero/section.html', line: '{% section "marketing/hero", headline: "Hello" %}' },
    { kind: 'component', name: /^heading\/masthead$/, file: 'packages/web/themes/base/_components/heading/masthead/component.html', line: '{% component "heading/masthead" %}' },
    { kind: 'layout', name: /^blueprint\/pricing$/, file: 'packages/web/core/_layouts/blueprint/pricing.html', line: 'layout: blueprint/pricing' },
    { kind: 'layout', name: /^frontend\/core\/base$/, file: 'packages/web/themes/base/_layouts/frontend/core/base.html', line: 'layout: frontend/core/base' },
    { kind: 'include', name: /^core\/brandmark\.html$/, file: 'packages/web/core/_includes/core/brandmark.html', line: '{% include core/brandmark.html class="logo" %}' },
    { kind: 'module', name: /form-manager/, file: 'packages/client/src/modules/form-manager.js', line: "import { FormManager } from '@omega.js/client/modules/form-manager.js';" },
    { kind: 'module', name: /tray/, file: TRAY, line: "const tray = require('@omega.js/desktop/lib/tray');" },
    { kind: 'module', name: /messaging/, file: 'packages/extension/src/lib/messaging.js', line: "import messaging from '@omega.js/extension/lib/messaging';" },
    { kind: 'module', name: /charts/, file: 'packages/web/core/js/libs/charts.js', line: "import { draw } from '__main_assets__/js/libs/charts.js';" },
    { kind: 'filter', name: /money/i, file: 'packages/template-kit/src/filters.js', line: '{{ plan.price | omega_money }}' },
    { kind: 'tag', name: /^omega_image$/, file: 'packages/template-kit/src/tags/media.js', line: '{% omega_image "/assets/images/team.jpg", alt="Team" %}' },
    { kind: 'page', name: /^\/pricing$/, file: 'packages/web/defaults/pages/pricing.html', line: 'permalink: /pricing' },
  ];

  // A file a brand can have too, by its place in the target
  const PLACED = {
    'packages/web/core/_layouts/blueprint/pricing.html': 'src/_layouts/blueprint/pricing.html',
    'packages/web/themes/base/_sections/marketing/hero/section.html': 'src/_sections/marketing/hero/section.html',
    'packages/web/core/css/main.scss': 'src/assets/css/main.scss',
    'packages/web/scaffold/src/service-worker.js': 'src/service-worker.js',
    'packages/desktop/src/defaults/src/main.js': 'src/main.js',
    'packages/extension/src/defaults/hooks/build/post.js': 'hooks/build/post.js',
    'packages/desktop/src/defaults/gulpfile.js': 'gulpfile.js',
    'packages/extension/src/defaults/config/messages.json': 'config/messages.json',
    'packages/backend/templates/firebase.json': 'firebase.json',
    'packages/backend/templates/index.js': 'src/index.js',
    'packages/backend/templates/public/404.html': 'src/public/404.html',
  };
  // Files omega writes anew by itself
  const REWRITTEN = ['packages/desktop/src/defaults/.github/workflows/build.yml', 'packages/web/scaffold/_.gitignore', 'packages/backend/src/defaults/test/README.md'];

  const written = (value) => ({
    ...Object.fromEntries([...NAMED.map(({ file }) => file), ...Object.keys(PLACED), ...REWRITTEN].map((file) => [
      file, file.endsWith('.js') ? `function omegaMoney() { return ${value}; }\nmodule.exports = { omegaMoney };\n` : `<p>${value}</p>\n`,
    ])),
    ...doorMap('client', { './modules/*': './dist/modules/*' }),
    ...doorMap('desktop', { './lib/tray': './dist/lib/tray.js' }),
    ...doorMap('extension', { './lib/messaging': './dist/lib/messaging.js' }),
    'packages/template-kit/src/tags/index.js': "const { omegaMoney } = require('./media.js');\nconst TAGS = {\n  omega_image: omegaMoney,\n};\nmodule.exports = { TAGS };\n",
  });

  test('a changed file of each row of the table: its kind, its name and what a brand writes', () => {
    const parts = partsBetween(written(1), written(2));

    for (const { kind, name, file, line } of NAMED) {
      const found = parts.filter((part) => part.kind === kind && part.file === file);
      assert.deepStrictEqual(usesOf(found, kind, [line]), [line], `${kind} of ${file}: ${JSON.stringify(found)}`);
      for (const part of found) assert.match(part.name, name, file);
    }
    for (const [file, place] of Object.entries(PLACED)) {
      const found = parts.filter((part) => part.kind === 'file' && part.file === file);
      assert.deepStrictEqual(found.map((part) => [part.name, ...part.texts].includes(place)), [true], `${file}: ${JSON.stringify(found)}`);
    }
    assert.deepStrictEqual(parts.filter(({ file }) => REWRITTEN.includes(file)), []);

    const covered = [...NAMED.map(({ kind }) => kind), 'file'];
    assert.deepStrictEqual(PARTS.map(({ kind }) => kind).filter((kind) => !covered.includes(kind)), [], 'a row with no changed file here');
  });

  test('the real omega: each place the tables name holds a file, so one that moved is noticed', () => {
    const files = trackedFiles(ROOT, ['packages']);
    const holds = (place) => files.some((file) => file === place || file.startsWith(`${place}/`));

    const patterns = PARTS.flatMap(({ of }) => of).filter((place) => !files.some((file) => place.test(file)));
    const doors = DOOR_PACKAGES.map((name) => doorsOf(name, (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')));
    assert.deepStrictEqual(DOOR_PACKAGES.filter((name, at) => doors[at].length === 0), [], 'a package with no name to import');
    const places = [
      ...SURFACES.flatMap(({ entries, modules }) => [...entries, ...modules]), ...HOLDINGS.flatMap(({ holds }) => Object.values(holds).flat()),
      ...doors.flat().map(({ file }) => file.replace(/\/\*$/, '')),
    ];

    assert.deepStrictEqual({ patterns: patterns.map(String), places: places.filter((place) => !holds(place)) }, { patterns: [], places: [] });
  });

  test('a changed library of the backend: what ctx and omega hold of it is a use in a backend, whichever file changed', () => {
    const BACKEND = 'packages/backend/src/omega';
    const files = (value) => ({
      [`${BACKEND}/libraries/ai/providers/openai.js`]: `module.exports = () => ${value};\n`,
      [`${BACKEND}/libraries/push.js`]: `module.exports = { createPush: () => ${value} };\n`,
      [`${BACKEND}/libraries/recaptcha.js`]: `module.exports = () => ${value};\n`,
    });

    const parts = partsBetween(files(1), files(2)).filter(({ kind }) => kind === 'module');

    const lines = ['await ctx.ai.request({});', 'const { ai } = omega.ai;', 'ctx.push.send();', 'ctx.email.send();', 'ctx.recaptcha();'];
    assert.deepStrictEqual(usesOf(parts, 'module', lines), lines.slice(0, 3));
    assert.deepStrictEqual([...new Set(parts.flatMap(({ types }) => types))], ['backend']);
  });

  test('a member that is called itself and only hands on: a change of the code behind it is a change of the member', () => {
    const CODE = {
      'packages/backend/src/omega/services/metadata.js': { line: 'ctx.metadata({ tag }, document);', types: ['backend'] },
      'packages/backend/src/omega/services/storage.js': { line: "omega.storage({ name: 'cache' }).get('a');", types: ['backend'] },
      'packages/backend/src/omega/context/logging.js': { line: "ctx.log('Started');", types: ['backend'] },
      'packages/client/src/modules/request.js': { line: "await omega.request('/omega/user/token');", types: ['desktop', 'extension', 'web'] },
      'packages/web/core/js/libs/tracking-consent.js': { line: 'const { analytics } = omega.getTrackingConsent();', types: ['web'] },
      'packages/config/src/environment.js': { line: 'if (omega.isDevelopment()) start();', types: ['backend', 'desktop', 'extension', 'web'] },
    };
    const files = (value) => Object.fromEntries(Object.keys(CODE).map((file) => [file, `module.exports = () => ${value};\n`]));

    const parts = partsBetween(files(1), files(2)).filter(({ kind }) => kind === 'module');

    for (const [file, { line, types }] of Object.entries(CODE)) {
      const named = parts.filter((part) => part.file === file && usesOf([part], 'module', [line]).length > 0);
      assert.deepStrictEqual([...new Set(named.flatMap((part) => part.types))].sort(), types, `${file}: ${line}`);
    }
  });

  test('a changed file behind a name a brand imports: the name counts when it hands the file on, not when it only loads it', () => {
    const files = (value) => ({
      ...doorMap('desktop', { './build': './dist/build.js', './config': './dist/vendor/config/index.js' }),
      'packages/desktop/src/build.js': "const { getMode } = require('./utils/mode.js');\nconst { limit } = require('./utils/limit.js');\nfunction run() { return limit; }\nmodule.exports = { getMode, run };\n",
      'packages/desktop/src/utils/mode.js': `module.exports = { getMode: () => ${value} };\n`,
      'packages/desktop/src/utils/limit.js': `module.exports = { limit: ${value} };\n`,
      'packages/config/src/index.js': `const { merge } = require('./merge.js');\nmodule.exports = { merge };\n`,
      'packages/config/src/merge.js': `module.exports = { merge: () => ${value} };\n`,
    });

    const parts = partsBetween(files(1), files(2)).filter(({ kind }) => kind === 'module');

    assert.deepStrictEqual(parts.map(({ name, file }) => ({ name, file })), [
      { name: '@omega.js/desktop/config', file: 'packages/config/src/merge.js' },
      { name: '@omega.js/desktop/build', file: 'packages/desktop/src/utils/mode.js' },
    ]);
  });

  test('a changed file behind a test door: the door of each package that hands it on, and no other', () => {
    const files = (value) => ({
      ...doorMap('web', { './test': { types: './dist/test/index.d.mts', default: './dist/test/index.mjs' } }),
      ...doorMap('backend', { './test': { types: './dist/test/index.d.mts', default: './dist/test/index.mjs' } }),
      ...doorMap('devkit', { './test': { types: './src/test/index.d.mts', default: './src/test/index.mjs' } }),
      'packages/web/src/test/index.mjs': "export * from '@omega.js/devkit/test';\nexport { casePage } from './case-page.js';\n",
      'packages/web/src/test/case-page.js': `export const casePage = () => ${value};\n`,
      'packages/web/src/test/fixtures/page.js': `export const page = ${value};\n`,
      'packages/backend/src/test/index.mjs': "export * from '@omega.js/devkit/test';\n",
      'packages/devkit/src/test/index.mjs': "export { runOk } from './run-ok.js';\n",
    });
    const changedDoors = (before, after) => namesOf(partsBetween(before, after), 'module');

    assert.deepStrictEqual(changedDoors(files(1), files(2)), ['@omega.js/web/test']);
    const runOk = (value) => ({ ...files(1), 'packages/devkit/src/test/run-ok.js': `export const runOk = () => ${value};\n` });
    assert.deepStrictEqual(changedDoors(runOk(1), runOk(2)), ['@omega.js/backend/test', '@omega.js/web/test']);
  });
});

// ─── The functions ───────────────────────────────────────────────────────────

describe('changed-parts: a function', () => {
  test('one whose code changed, one whose comment changed and one that stayed: the first alone is a part', () => {
    const tray = (show, hide) => `const tray = {\n  ${show},\n  ${hide},\n  keep() { return 3; },\n};\nmodule.exports = tray;\n`;

    const parts = partsBetween(
      { [TRAY]: tray('show() { return 1; }', '// Closes it\n  hide() { return 2; }') },
      { [TRAY]: tray('show() { return 10; }', '// Closes the menu\n  hide() { /* at once */ return  2; }') },
    );

    assert.deepStrictEqual(usesOf(parts, 'function', ['omega.tray.show();', 'omega.tray.hide();', 'omega.tray.keep();']), ['omega.tray.show();']);
  });

  test('one that is gone is a part', () => {
    const file = 'packages/backend/src/omega/services/usage.js';
    const usage = (more) => `class Usage {\n  consume() { return 1; }\n${more}}\nmodule.exports = Usage;\n`;

    const parts = partsBetween({ [file]: usage('  forKey() { return 2; }\n') }, { [file]: usage('') });

    assert.deepStrictEqual(usesOf(parts, 'function', ["ctx.usage.consume('exports');", 'ctx.usage.forKey(key);']), ['ctx.usage.forKey(key);']);
  });

  test('a changed _helper() is no part', () => {
    const tray = (value) => `const tray = {};\ntray.show = function () { return 1; };\ntray._draw = function () { return ${value}; };\nmodule.exports = tray;\n`;

    const parts = partsBetween({ [TRAY]: tray(1) }, { [TRAY]: tray(2) });

    assert.deepStrictEqual(namesOf(parts, 'function'), []);
  });

  test('initialize() of the app\'s theme.js: omega.theme.initialize( is its use, and omega.initialize( is not', () => {
    const file = 'packages/desktop/src/lib/theme.js';
    const theme = (value) => `const theme = {\n  initialize(omega) { return ${value}; },\n};\nmodule.exports = theme;\n`;

    const parts = partsBetween({ [file]: theme(1) }, { [file]: theme(2) });

    assert.deepStrictEqual(usesOf(parts, 'function', ['await omega.initialize();', 'omega.theme.initialize();']), ['omega.theme.initialize();']);
  });

  test('getUser() of the account: omega.auth.getUser( is its use, though auth.js does not define it, on a website, in an app and in an extension', () => {
    const file = 'packages/account/src/account-holder.js';
    const holder = (value) => `class AccountHolder {\n  async getUser() { return ${value}; }\n}\nmodule.exports = { AccountHolder };\n`;

    const parts = partsBetween(
      { [file]: holder(1), 'packages/client/src/modules/auth.js': 'export class Auth {\n  signOut() { return 1; }\n}\n' },
      { [file]: holder(2) },
    );

    const line = 'const user = await omega.auth.getUser();';
    assert.deepStrictEqual(usesOf(parts, 'function', [line]), [line]);
    const types = parts.filter((part) => usesOf([part], 'function', [line]).length > 0).flatMap((part) => part.types);
    assert.deepStrictEqual([...new Set(types)].sort(), ['desktop', 'extension', 'web']);
  });
});

describe('changed-parts: what a backend holds', () => {
  const BACKEND = 'packages/backend/src/omega';

  test('a function of a service: a use through ctx and through omega', () => {
    const file = `${BACKEND}/services/usage.js`;
    const usage = (value) => `class Usage {\n  consume() { return ${value}; }\n  read() { return 1; }\n}\nmodule.exports = Usage;\n`;

    const parts = partsBetween({ [file]: usage(1) }, { [file]: usage(2) });

    const lines = ["await ctx.usage.consume('exports');", 'omega.usage.consume();', 'ctx.usage.read();'];
    assert.deepStrictEqual(usesOf(parts, 'function', lines), lines.slice(0, 2));
  });

  test('a function in an object set on the instance: omega.routes.run( is its use, and omega.run( is not', () => {
    const file = `${BACKEND}/index.js`;
    const omega = (value) => `class Omega {\n  constructor() {\n    this.routes = { run: () => ${value} };\n  }\n}\nmodule.exports = new Omega();\n`;

    const parts = partsBetween({ [file]: omega(1) }, { [file]: omega(2) });

    assert.deepStrictEqual(usesOf(parts, 'function', ["omega.routes.run('items', { req, res });", 'omega.run();']), ["omega.routes.run('items', { req, res });"]);
  });

  test('a getter of the account: it is read through ctx.user, and not called', () => {
    const file = 'packages/account/src/user.js';
    const user = (value) => `class User {\n  get plan() { return ${value}; }\n  get uid() { return 1; }\n}\nmodule.exports = User;\n`;

    const parts = partsBetween({ [file]: user(1) }, { [file]: user(2) });

    assert.deepStrictEqual(usesOf(parts, 'function', ["if (ctx.user.plan === 'pro') start();", 'log(ctx.user.uid);']), ["if (ctx.user.plan === 'pro') start();"]);
  });
});

// ─── The values ──────────────────────────────────────────────────────────────

describe('changed-parts: a default, a command and a field of the account', () => {
  test('a default that went from true to false is a part for the targets that have it, with both values, and a first default is none', () => {
    const parts = partsBetween(
      omegaValues({ defaults: { web: { reading: { prefetch: true } }, backend: { usage: { days: 30 } } } }),
      omegaValues({ defaults: { web: { reading: { prefetch: false, depth: 3 } }, backend: { usage: { days: 30 } } } }),
      changedValues,
    );

    const defaults = parts.filter(({ kind }) => kind === 'default');
    assert.deepStrictEqual(defaults.map(({ name, types }) => ({ name, types })), [{ name: 'reading.prefetch', types: ['web'] }]);
    for (const value of ['true', 'false']) assert.ok(JSON.stringify(defaults[0]).includes(value), JSON.stringify(defaults[0]));
  });

  test('a command and a field that are gone are parts, and an added one is none', () => {
    const parts = partsBetween(
      omegaValues({ commands: ['build', 'purge'], fields: { auth: { uid: FIELD }, affiliate: { referrer: FIELD } } }),
      omegaValues({ commands: ['build', 'polish'], fields: { auth: { uid: FIELD }, affiliate: { source: FIELD } } }),
      changedValues,
    );

    assert.deepStrictEqual({ commands: namesOf(parts, 'command'), fields: namesOf(parts, 'field') }, { commands: ['purge'], fields: ['affiliate.referrer'] });
  });

  test('the read of an older commit leaves nothing in .omega/brand-check/', () => {
    const { root, commits: [from, to] } = omegaWith(
      omegaValues({ defaults: { web: { reading: { prefetch: true } } } }),
      omegaValues({ defaults: { web: { reading: { prefetch: false } } } }),
    );

    assert.deepStrictEqual(namesOf(changedValues(root, from, to, ownEnv()), 'default'), ['reading.prefetch'], 'the older commit was read');
    assert.deepStrictEqual(jetpack.list(path.join(root, '.omega', 'brand-check')) ?? [], []);
  });
});

// ─── The words that are gone ─────────────────────────────────────────────────

describe('changed-parts: a word that is gone', () => {
  const ENGINE = 'packages/web/src/engine.js';
  const gone = ({ root, commits }) => goneWords(root, commits[0], commits.at(-1), ownEnv());

  test('a word taken out of one file that another still holds is not gone', () => {
    const omega = omegaWith(
      { [ENGINE]: 'omega.url.api();\n', 'packages/web/core/js/core/motion.js': 'open(omega.url.api());\n' },
      { [ENGINE]: 'start();\n' },
    );

    assert.deepStrictEqual(gone(omega), []);
  });

  test('a word that one commit of the range added and a later one took out is gone', () => {
    const omega = omegaWith({ [ENGINE]: 'start();\n' }, { [ENGINE]: "mark('data-omega-glow');\n" }, { [ENGINE]: 'stop();\n' });

    assert.deepStrictEqual(gone(omega), ['data-omega-glow']);
  });

  test('a word that stands only in the notes and in a src/migrate folder is gone, and one that stood nowhere else never was omega\'s', () => {
    const rules = 'packages/manager/src/migrate/rules.js';
    const omega = omegaWith(
      { [ENGINE]: 'ctx.fetch();\n', [rules]: "move('ctx.fetch', 'ctx.call');\nmove('site.tagline', 'site.motto');\n" },
      { [ENGINE]: 'start();\n', [rules]: "move('ctx.fetch', 'ctx.call');\n", [REGISTER]: '# Breaking changes\n\n`ctx.fetch` is gone.\n' },
    );

    assert.deepStrictEqual(gone(omega), ['ctx.fetch']);
  });

  test('a link to omega\'s repo and the path of a file of omega\'s are no word, and a route is one', () => {
    const omega = omegaWith(
      { [ENGINE]: "see('https://github.com/omegajs-dev/omega/wiki/start');\nload('packages/backend/src/omega/old/file.js', '../dist/omega/old.js');\nfetch('/omega/user/orders');\n" },
      { [ENGINE]: 'start();\n' },
    );

    assert.deepStrictEqual(gone(omega), ['/omega/user/orders']);
  });
});

// ─── When something shipped ──────────────────────────────────────────────────

describe('changed-parts: when something shipped', () => {
  test('a commit of tests and docs alone ships nothing and changes no part; one before it that ships answers its time', () => {
    const { root, commits: [first, ships, quiet] } = omegaWith(
      { [TRAY]: 'module.exports = { show() { return 1; } };\n' },
      { [TRAY]: 'module.exports = { show() { return 2; } };\n' },
      { 'packages/desktop/test/main/tray.test.js': 'check();\n', 'docs/desktop/index.md': '# Desktop\n' },
    );
    const env = ownEnv();

    assert.strictEqual(lastShipped(root, ships, quiet, env), null);
    assert.deepStrictEqual(changedParts(root, ships, quiet, env), []);
    assert.strictEqual(lastShipped(root, first, quiet, env), git(root, 'show', '-s', '--format=%cI', ships));
  });

  test('a commit of omega\'s own translations alone ships: a website is built from them', () => {
    const { root, commits: [before, ships] } = omegaWith({ [TRAY]: 'module.exports = {};\n' }, { 'packages/web/translations/es/pages/about.json': { title: 'Acerca de' } });

    assert.strictEqual(lastShipped(root, before, ships, ownEnv()), git(root, 'show', '-s', '--format=%cI', ships));
  });

  test('a release ships nothing of its own: it is the version of each package and the changelog alone', () => {
    const { root, commits: [first] } = omegaWith({ [TRAY]: 'module.exports = {};\n' });
    const env = ownEnv();
    const version = (value) => ({ 'packages/desktop/package.json': { name: '@omega.js/desktop', version: value }, 'CHANGELOG.md': `# ${value}\n` });

    const release = commitIn(root, version('1.3.0'), 'chore(release): 1.3.0');
    assert.strictEqual(lastShipped(root, first, release, env), null);

    const later = commitIn(root, version('1.3.1'), 'chore(desktop): mend the package');
    assert.strictEqual(lastShipped(root, first, later, env), git(root, 'show', '-s', '--format=%cI', later), 'another commit to a package.json ships');
  });
});
