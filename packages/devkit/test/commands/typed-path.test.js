/**
 * The one reading of a path typed after an omega command: from the folder the
 * command runs in, spelled again from the folder a child runs in, and printed
 * by that child from the folder its user typed in.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');

const {
  resolveTyped, respell, respellArgs, isGlob, isInside, typedFromEnv, shownPath, shownFile,
} = require('../../src/typed-path.js');
const { findVerb } = require('../../src/verbs.js');

// A brand root and one target of it; no file is read for these, so neither exists.
const BRAND = path.resolve(path.sep, 'work', 'acme');
const TARGET = path.join(BRAND, 'targets', 'web');
const SUITE = path.join(TARGET, 'test', 'build', 'config.test.js');

describe('resolveTyped', () => {
  test('a typed path starts at the folder it is read from, whichever way it is spelled', () => {
    const spellings = ['test/build/config.test.js', './test/build/config.test.js', '../web/test/build/config.test.js', 'test\\build\\config.test.js', SUITE];

    for (const typed of spellings) assert.strictEqual(resolveTyped(typed, TARGET), SUITE, typed);
  });

  test('with no folder given, it starts at the folder the command runs in', () => {
    assert.strictEqual(resolveTyped('test/build'), path.join(process.cwd(), 'test', 'build'));
  });
});

describe('respell', () => {
  test('a path typed at the brand root is the same path spelled from the target, and back', () => {
    assert.strictEqual(respell('targets/web/test/build', BRAND, TARGET), 'test/build');
    assert.strictEqual(respell('targets\\web\\test\\build', BRAND, TARGET), 'test/build');
    assert.strictEqual(respell('test/build', TARGET, BRAND), 'targets/web/test/build');
  });

  test('the folder itself is spelled as a dot', () => {
    for (const typed of ['targets/web', 'targets/web/', './targets/web']) assert.strictEqual(respell(typed, BRAND, TARGET), '.', typed);
  });

  test('a path outside the folder climbs out of it', () => {
    assert.strictEqual(respell('node_modules/@omega.js/web/test/build', BRAND, TARGET), '../../node_modules/@omega.js/web/test/build');
  });

  test('a glob keeps its pattern, spelled from the other folder', () => {
    assert.strictEqual(respell('targets/web/test/**/*.{rules,routes}.test.js', BRAND, TARGET), 'test/**/*.{rules,routes}.test.js');
    assert.strictEqual(respell('test/[a-c]?.test.js', TARGET, BRAND), 'targets/web/test/[a-c]?.test.js');
  });
});

describe('isInside', () => {
  test('a folder holds itself and what is under it, a child whose name opens with two dots included', () => {
    for (const at of [TARGET, SUITE, path.join(TARGET, '..foo')]) assert.strictEqual(isInside(TARGET, at), true, at);
  });

  test('a sibling sharing its name\'s start, and its parent, are outside', () => {
    for (const at of [`${TARGET}-old`, BRAND]) assert.strictEqual(isInside(TARGET, at), false, at);
  });
});

describe('respellArgs', () => {
  const respelled = (verb, args) => respellArgs(args, findVerb(verb).paths, BRAND, TARGET);

  test('a flag\'s empty path stays empty, after = or a space, beside a path that is re-spelled', () => {
    assert.deepStrictEqual(respelled('sign-windows', ['--in=', '--out=targets/web/signed']), ['--in=', '--out=signed']);
    assert.deepStrictEqual(respelled('sign-windows', ['--in', '', '--out', 'targets/web/signed']), ['--in', '', '--out', 'signed']);
  });

  test('a test path after --yes is a path, and is re-spelled', () => {
    assert.deepStrictEqual(respelled('test', ['--yes', 'targets/web/test/build']), ['--yes', 'test/build']);
  });

  test('of a cdp line, the file a shot or a capture writes is a path, and no other word is', () => {
    assert.deepStrictEqual(respelled('cdp', ['shot', 'main', 'targets/web/shot.png']), ['shot', 'main', 'shot.png']);
    assert.deepStrictEqual(respelled('cdp', ['capture', 'targets/web/out']), ['capture', 'out']);
    assert.deepStrictEqual(respelled('cdp', ['eval', 'main', 'targets/web/title']), ['eval', 'main', 'targets/web/title']);
  });
});

describe('shownPath, on the env a parent hands through typedFromEnv', () => {
  // A brand that exists: a parent started in it hands its child the folder the child starts in.
  const brand = writeTree({ 'targets/web/package.json': '{}', 'targets/admin/package.json': '{}' }, 'omega-typed-path-');
  const web = path.join(brand, 'targets', 'web');
  const handed = typedFromEnv(brand, web);

  test('a path prints from the folder its user typed in, and from the command\'s own with nothing handed', () => {
    assert.strictEqual(shownPath('src/_includes/core/head.html', { env: handed, cwd: web }), 'targets/web/src/_includes/core/head.html');
    assert.strictEqual(shownPath('src/_includes/core/head.html', { env: {}, cwd: web }), 'src/_includes/core/head.html');
  });

  test('a child started in another folder ignores the folder its env was handed for another', () => {
    assert.strictEqual(shownPath('src/_includes/core/head.html', { env: handed, cwd: path.join(brand, 'targets', 'admin') }), 'src/_includes/core/head.html');
  });

  test('shownFile prints a file it is handed whole the same way', () => {
    const file = path.join(web, 'logs', 'deploy.log');
    assert.strictEqual(shownFile(file, { env: handed, cwd: web }), 'targets/web/logs/deploy.log');
    assert.strictEqual(shownFile(file, { env: {}, cwd: web }), path.join('logs', 'deploy.log'));
  });

  test('an absolute path and a page URL print as they are', () => {
    for (const spelled of [path.join(web, 'src', 'index.html'), '/pricing']) assert.strictEqual(shownPath(spelled, { env: handed, cwd: web }), spelled);
  });
});

describe('isGlob', () => {
  test('a text holding *, ?, [ or { is a glob, and any other is a path', () => {
    for (const typed of ['test/*.test.js', 'test/?.test.js', 'test/[ab].test.js', 'test/{a,b}.test.js']) assert.strictEqual(isGlob(typed), true, typed);
    for (const typed of ['test/build/config.test.js', '../../node_modules/@omega.js/web/test', '.']) assert.strictEqual(isGlob(typed), false, typed);
  });
});
