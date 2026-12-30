/**
 * The verb registry: every row well-formed, every token meaning one verb per
 * CLI, and every CLI's own table covered, so a verb added to a CLI without a
 * registry row fails here. The CLIs are read from their real source files.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');

const { VERBS, TARGET_ORDER, SCOPES, FANOUTS, tokensOf, findVerb, verbOf, skipsBootSteps, verbEnvironment } = require('../../src/verbs.js');

const PACKAGES = path.join(__dirname, '..', '..', '..');
const FIELDS = ['name', 'aliases', 'scope', 'owners', 'fanout', 'order', 'dryRun', 'readOnly', 'paths'];

/**
 * A router CLI's alias table, read from its source: the object literal after
 * `marker`, evaluated as the literal it is (comments and all).
 */
function aliasTable(pkg, marker) {
  const source = fs.readFileSync(path.join(PACKAGES, pkg, 'src', 'cli.js'), 'utf8');
  const open = source.indexOf('{', source.indexOf(marker));
  assert.ok(source.includes(marker) && open !== -1, `${pkg}/src/cli.js carries "${marker}"`);

  let depth = 0;
  let close = open;
  for (; close < source.length; close++) {
    if (source[close] === '{') depth++;
    if (source[close] === '}' && --depth === 0) break;
  }
  return new Function(`return (${source.slice(open, close + 1)});`)();
}

/** The verbs a router CLI's commands/ directory answers to, one per file. */
function commandFiles(pkg) {
  return fs.readdirSync(path.join(PACKAGES, pkg, 'src', 'commands'))
    .filter((file) => file.endsWith('.js'))
    .map((file) => file.slice(0, -3));
}

/** A CLI's surface as { verb: aliases }: its alias table plus every command file. */
function withCommandFiles(pkg, table) {
  const surface = { help: [], ...table };
  for (const verb of commandFiles(pkg)) surface[verb] = surface[verb] || [];
  return surface;
}

/** A router CLI's surface, its alias table read from the literal after `marker`. */
function routerSurface(pkg, marker) {
  return withCommandFiles(pkg, aliasTable(pkg, marker));
}

const BACKEND_COMMANDS = require(path.join(PACKAGES, 'backend', 'src', 'cli', 'command-table.js')).COMMANDS;

/** Every CLI's surface by package name. */
function clis() {
  return {
    '@omega.js/manager': withCommandFiles('manager', require(path.join(PACKAGES, 'manager', 'src', 'cli.js')).config.aliases),
    '@omega.js/web': routerSurface('web', 'const ALIASES ='),
    '@omega.js/desktop': routerSurface('desktop', 'aliases: {'),
    '@omega.js/extension': routerSurface('extension', 'aliases: {'),
    '@omega.js/backend': Object.fromEntries(BACKEND_COMMANDS.map((command) => [command.name, command.aliases || []])),
  };
}

describe('verbs', () => {
  test('verbs: every row carries every field, each with an allowed value', () => {
    const CLIS = clis();
    for (const entry of VERBS) {
      assert.deepStrictEqual(Object.keys(entry).sort(), [...FIELDS].sort(), `${entry.name} carries exactly the registry fields`);
      assert.strictEqual(typeof entry.name, 'string');
      assert.ok(Array.isArray(entry.aliases), `${entry.name}.aliases is an array`);
      assert.ok(SCOPES.includes(entry.scope), `${entry.name}.scope "${entry.scope}"`);
      assert.ok(FANOUTS.includes(entry.fanout), `${entry.name}.fanout "${entry.fanout}"`);
      assert.ok(entry.owners.length > 0, `${entry.name} has an owner`);
      for (const owner of entry.owners) assert.ok(owner in CLIS, `${entry.name} owner ${owner} is one of the five CLIs`);
      // The one order constant, by reference: a per-row copy is the drift this table exists to stop
      assert.strictEqual(entry.order, entry.fanout === 'each' ? TARGET_ORDER : null, `${entry.name}.order`);
      assert.strictEqual(typeof entry.dryRun, 'boolean', `${entry.name}.dryRun`);
      assert.strictEqual(typeof entry.readOnly, 'boolean', `${entry.name}.readOnly`);
    }
  });

  test('verbs: names and aliases are unique, and the one shared token means one verb per CLI', () => {
    const CLIS = clis();
    const names = VERBS.map((entry) => entry.name);
    assert.deepStrictEqual(names, [...new Set(names)], 'no name repeats');

    const aliases = VERBS.flatMap((entry) => entry.aliases);
    assert.deepStrictEqual(aliases, [...new Set(aliases)], 'no alias repeats');

    const rowsOf = (token) => VERBS.filter((entry) => tokensOf(entry).includes(token));
    const shared = [...new Set(VERBS.flatMap(tokensOf))].filter((token) => rowsOf(token).length > 1);
    assert.deepStrictEqual(shared, ['serve'], 'serve (a dev alias AND the backend verb) is the only token two rows share');

    const [dev, serve] = rowsOf('serve');
    // A CLI owning both rows answers the token as the row that NAMES it, so its dev never lists it
    for (const owner of dev.owners.filter((owner) => serve.owners.includes(owner))) {
      assert.strictEqual((CLIS[owner].dev || []).includes('serve'), false, `${owner} answers serve as its own verb, never as dev`);
    }
    assert.strictEqual(findVerb('serve'), serve, 'the row that NAMES a token answers it');
  });

  test('verbs: every CLI\'s alias table and command set is a subset of the registry', () => {
    for (const [owner, surface] of Object.entries(clis())) {
      for (const [verb, aliases] of Object.entries(surface)) {
        const entry = VERBS.find((row) => row.name === verb);
        assert.ok(entry, `${owner} answers "${verb}", which has no registry row`);
        assert.ok(entry.owners.includes(owner), `the "${verb}" row names ${owner} among its owners`);
        for (const alias of aliases) {
          assert.ok(entry.aliases.includes(alias), `${owner}'s "${verb}" alias "${alias}" is in the registry row`);
        }
      }
    }
  });

  test('verbs: every owner a row names really answers that verb', () => {
    const CLIS = clis();
    for (const entry of VERBS) {
      for (const owner of entry.owners) {
        assert.ok(entry.name in CLIS[owner], `${owner} is listed as owning "${entry.name}" but its CLI has no such verb`);
      }
    }
  });

  test('verbs: status is contextless, the manager\'s alone, and runs once natively', () => {
    const row = findVerb('status');
    assert.ok(row, 'the status row exists');
    assert.deepStrictEqual({ scope: row.scope, owners: row.owners, fanout: row.fanout }, { scope: 'contextless', owners: ['@omega.js/manager'], fanout: 'root' });
  });

  test('verbs: status says on its row that it reads only, and a verb that writes says it does not', () => {
    assert.strictEqual(findVerb('status').readOnly, true);
    for (const name of ['onboard', 'manage', 'deploy']) assert.strictEqual(findVerb(name).readOnly, false, name);
  });

  test('skipsBootSteps: an invocation that reads only, by any token of its verb and past a leading flag, and migrate --execute writes', () => {
    assert.strictEqual(findVerb('migrate').readOnly, true);
    for (const args of [['migrate'], ['-m'], ['--migrate'], ['migration', '--target=web'], ['--target=web', 'migrate'], ['status'], ['status', '--json']]) {
      assert.strictEqual(skipsBootSteps(args), true, args.join(' '));
    }
    for (const args of [['migrate', '--execute'], ['--target=web', 'migrate', '--execute'], ['manage'], ['deploy'], []]) {
      assert.strictEqual(skipsBootSteps(args), false, args.join(' ') || 'no args');
    }
  });

  test('skipsBootSteps: a verb a commit waits for, which writes all the same, and not the one a push starts', () => {
    assert.strictEqual(findVerb('shrink').readOnly, false);
    for (const args of [['shrink'], ['shrink', '--index=x']]) assert.strictEqual(skipsBootSteps(args), true, args.join(' '));
    assert.strictEqual(skipsBootSteps(['snapshot']), false);
  });

  test('verbOf: --help wins over a positional, then the positional, then a flag alias', () => {
    assert.strictEqual(verbOf([]), null);
    assert.strictEqual(verbOf(['deploy', '--yes']), 'deploy');
    assert.strictEqual(verbOf(['--yes', 'deploy']), 'deploy');
    assert.strictEqual(verbOf(['deploy', '--help']), 'help');
    assert.strictEqual(verbOf(['-h']), 'help');
    assert.strictEqual(verbOf(['--deploy']), '--deploy');
  });

  test('verbEnvironment: dev, test, and each verb that makes, checks or ships an artifact have a word, by any token, and no other verb does', () => {
    const named = Object.fromEntries(VERBS.map((entry) => [entry.name, verbEnvironment(entry.name, { env: {} })]).filter(([, environment]) => environment));
    assert.deepStrictEqual(named, {
      dev: 'development', serve: 'development',
      test: 'testing',
      build: 'production', audit: 'production', deploy: 'production', package: 'production',
      publish: 'production', release: 'production', 'finalize-release': 'production',
      'validate-certs': 'production', 'sign-windows': 'production',
    });

    assert.deepStrictEqual(['start', '-t', '--build', '-d'].map((token) => verbEnvironment(token, { env: {} })), ['development', 'testing', 'production', 'production']);
    assert.deepStrictEqual([null, 'no-such-verb'].map((token) => verbEnvironment(token, { env: {} })), [undefined, undefined]);
  });

  test('verbEnvironment: a lane that already named OMEGA_ENVIRONMENT keeps its word', () => {
    assert.strictEqual(verbEnvironment('build', { env: { OMEGA_ENVIRONMENT: 'testing' } }), undefined);
  });

  test('verbs: the dispatcher derives its contextless and box sets from the registry', () => {
    const { CONTEXTLESS_VERBS, BOX_VERBS } = require('../../src/omega-bin.js');
    const contextless = VERBS.filter((entry) => entry.scope === 'contextless').flatMap(tokensOf);

    assert.deepStrictEqual([...CONTEXTLESS_VERBS].sort(), contextless.sort());
    assert.deepStrictEqual([...BOX_VERBS].sort(), ['runner', 'sign-windows']);
  });

  test('verbs: the brand guide\'s verb table lists every root verb, and names no verb the registry lacks', () => {
    const guide = fs.readFileSync(path.join(PACKAGES, '..', 'docs', 'manager', 'brand.md'), 'utf8');
    const section = guide.slice(guide.indexOf('## Verbs'), guide.indexOf('\n## ', guide.indexOf('## Verbs') + 1));
    // The table's first column is the verb's name in a code span
    const documented = [...section.matchAll(/^\| `([^`]+)` \|/gm)].map(([, name]) => name);

    const root = VERBS.filter((entry) => entry.scope === 'root').map((entry) => entry.name);
    assert.deepStrictEqual(root.filter((name) => !documented.includes(name)), [], 'every root verb has a row in docs/manager/brand.md § Verbs');
    assert.deepStrictEqual(documented.filter((name) => !root.includes(name)), [], 'every row there names a root verb of the registry');
  });
});
