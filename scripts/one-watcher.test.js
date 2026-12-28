/**
 * one-watcher guard: one file of omega watches files, `packages/devkit/src/watch.js`, and
 * every other place asks it. No shipped code beside it calls Node's `fs.watch` or
 * `fs.watchFile`, and none at all loads chokidar or gulp's `watch`. It follows a module by
 * the name a file gives it, never through another file.
 *
 * Run: npm test -- scripts/one-watcher.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, trackedFiles } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { parse, visit } = require('../packages/devkit/test/lib/_production-source.js');

const ROOT = path.join(__dirname, '..');
const HOME = 'packages/devkit/src/watch.js';
// A package's own suites and its fixtures ship too, and stand in for a brand's code
const NOT_CODE = /^packages\/[^/]+\/test\/|\/fixtures\//;

const NODE_FS = /^(?:node:)?fs(?:\/promises)?$/;
const WATCHERS = { fs: ['watch', 'watchFile'], gulp: ['watch'] };

/** The module of WATCHERS a specifier names, or undefined. */
const moduleOf = (specifier) => (NODE_FS.test(specifier) ? 'fs' : specifier in WATCHERS ? specifier : undefined);

/** What a `require('…')` or an `import('…')` loads, or null for any other node. */
function loaded(node) {
  if (node?.type === 'ImportExpression') return node.source.value;
  return node?.type === 'CallExpression' && node.callee.name === 'require' ? node.arguments[0]?.value : null;
}

/** Each watcher a source opens or loads by itself, as `{ line, what }`: `fs.watch`, `fs.watchFile`, `gulp.watch` or `chokidar`. */
function watchersIn(source) {
  const program = parse(source);
  const found = [];
  const say = (node, what) => found.push({ line: node.loc.start.line, what });
  // The name a file gives a module it loads whole
  const names = new Map();
  const take = (node, name, from) => { if (WATCHERS[from]?.includes(name)) say(node, `${from}.${name}`); };

  visit(program, (node) => {
    const specifier = node.type === 'ImportDeclaration' ? node.source.value : loaded(node);
    if (typeof specifier === 'string' && /^chokidar(?:\/|$)/.test(specifier)) say(node, 'chokidar');

    if (node.type === 'ImportDeclaration') {
      for (const { type, imported, local } of node.specifiers) {
        if (type === 'ImportSpecifier') take(node, imported.name, moduleOf(specifier));
        else names.set(local.name, moduleOf(specifier));
      }
    }
    const from = node.type === 'VariableDeclarator' && loaded(node.init);
    if (typeof from === 'string') {
      if (node.id.type === 'Identifier') names.set(node.id.name, moduleOf(from));
      else for (const { key } of node.id.properties || []) take(node, key?.name, moduleOf(from));
    }
  });
  visit(program, ({ type, callee }) => {
    if (type !== 'CallExpression' || callee.type !== 'MemberExpression') return;
    const direct = loaded(callee.object);
    take(callee, callee.property.name, typeof direct === 'string' ? moduleOf(direct) : names.get(callee.object.name));
  });
  return found.sort((a, b) => a.line - b.line);
}

describe('one-watcher', () => {
  test('each form of a second watcher is named with its line; a stand-in for one, another object\'s `watch` and a comment are not', () => {
    const source = [
      'const fs = require(\'node:fs\');',
      'fs.watch(dir, () => {});',
      'const { watchFile: poll } = require(\'fs\');',
      'const chokidar = require(\'chokidar\');',
      'const { src, watch, series } = require(\'gulp\');',
      'require(\'gulp\').watch(globs, task);',
      '// fs.watch(dir) and require(\'chokidar\')',
      'fs.watch = silent;',
      'elev.watch();',
      'watchFiles({ paths: dir, onChange });',
    ].join('\n');

    assert.deepStrictEqual(watchersIn(source), [
      { line: 2, what: 'fs.watch' },
      { line: 3, what: 'fs.watchFile' },
      { line: 4, what: 'chokidar' },
      { line: 5, what: 'gulp.watch' },
      { line: 6, what: 'gulp.watch' },
    ]);
    assert.deepStrictEqual(watchersIn('import { watch } from \'node:fs\';\nimport gulp from \'gulp\';\ngulp.watch(globs);'), [
      { line: 1, what: 'fs.watch' },
      { line: 3, what: 'gulp.watch' },
    ]);
  });

  test('no shipped code but the one watcher opens a watch of its own', () => {
    const files = trackedFiles(ROOT, ['js', 'cjs', 'mjs'].map((ending) => `:(glob)packages/**/*.${ending}`))
      .filter((file) => !NOT_CODE.test(file) && fs.existsSync(path.join(ROOT, file)));
    const opened = files.flatMap((file) => {
      const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
      return /watch|chokidar/.test(source) ? watchersIn(source).map(({ line, what }) => ({ file, line, what })) : [];
    });
    const own = opened.filter(({ file, what }) => file === HOME && what.startsWith('fs.'));
    const others = opened.filter((each) => !own.includes(each)).map(({ file, line, what }) => `${file}:${line} ${what}`);

    assert.ok(own.length > 0, `the walk found no watch in ${HOME}, so this case would prove nothing`);
    assert.deepStrictEqual(others, [], `ask watchFiles of @omega.js/devkit/watch instead:\n  ${others.join('\n  ')}`);
  });
});
