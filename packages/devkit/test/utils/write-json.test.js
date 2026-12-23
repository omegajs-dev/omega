/**
 * write-json tests: the family's ONE JSON writer. Its bytes are the contract
 * every manifest, lock and config file on disk shares (two-space JSON, exactly
 * one trailing newline), and the production trees reach disk through it alone.
 * `replaceJson` puts a whole file in the old one's place, or leaves the old one as it is.
 */

const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { writeJson, replaceJson } = require('@omega.js/devkit/write-json');
const { PACKAGES_DIR, productionFiles, parse, visit } = require('../lib/_production-source.js');

const WRITER = path.join(PACKAGES_DIR, 'devkit', 'src', 'write-json.js');

// Writers of files that are not JSON documents, so writeJson is not theirs.
const NOT_JSON_DOCUMENTS = new Set([
  'backend/src/cli/commands/logs.js', // appends JSON Lines, one record per line
  'desktop/src/gulp/tasks/sass.js', // writes compact source maps (.map)
]);

// The calls that put bytes on disk: node's fs family by name, fs-jetpack's by its receiver.
const FS_WRITERS = new Set(['writeFileSync', 'writeFile', 'appendFileSync', 'appendFile']);
const JETPACK_WRITERS = new Set(['write', 'writeAsync', 'append', 'appendAsync']);

// The reason a case that needs a folder nobody may write into skips
const EVERY_FOLDER_OPEN = (process.platform === 'win32' && 'no folder mode refuses a write on Windows')
  || (process.getuid() === 0 && 'root writes into any folder');

const isStringify = (node) => node.type === 'CallExpression'
  && node.callee.type === 'MemberExpression'
  && node.callee.object.name === 'JSON'
  && node.callee.property.name === 'stringify';

// Every disk write in one file whose arguments build their text with JSON.stringify.
function stringifiedWrites(file) {
  const source = fs.readFileSync(file, 'utf8');
  const hits = [];
  visit(parse(source), (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee;
    const name = callee.type === 'MemberExpression' ? callee.property.name : callee.name;
    const receiver = callee.type === 'MemberExpression' ? source.slice(callee.object.start, callee.object.end) : '';
    const writes = FS_WRITERS.has(name) || (JETPACK_WRITERS.has(name) && /jetpack/i.test(receiver));
    if (!writes) return;
    let stringified = false;
    node.arguments.forEach((argument) => visit(argument, (inner) => { stringified = stringified || isStringify(inner); }));
    if (stringified) hits.push(`${path.relative(PACKAGES_DIR, file)}:${node.loc.start.line}`);
  });
  return hits;
}

describe('write-json', () => {
  test('writeJson writes two-space JSON ending in exactly one newline', () => {
    const dir = mkTmp('devkit-write-json-');
    const file = path.join(dir, 'package.json');

    writeJson(file, { name: 'consumer', files: ['src/'], engines: { node: '>=24' } });

    assert.strictEqual(fs.readFileSync(file, 'utf8'), [
      '{',
      '  "name": "consumer",',
      '  "files": [',
      '    "src/"',
      '  ],',
      '  "engines": {',
      '    "node": ">=24"',
      '  }',
      '}',
      '',
    ].join('\n'));
  });

  // The open handle is the other run, reading while this one saves
  test('replaceJson: a run already reading the file reads the old one to its end, and the next reader gets the new one', { skip: process.platform === 'win32' && 'Windows refuses to replace an open file' }, (t) => {
    const dir = mkTmp('devkit-replace-json-');
    const file = path.join(dir, 'tokens.json');
    fs.writeFileSync(file, 'the old file\n');
    const reader = fs.openSync(file, 'r');
    t.after(() => fs.closeSync(reader));

    replaceJson(file, { token: 'new' }, { mode: 0o600 });

    assert.strictEqual(fs.readFileSync(reader, 'utf8'), 'the old file\n');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), '{\n  "token": "new"\n}\n');
    // A copy left beside it would hold the same secret
    assert.deepStrictEqual(fs.readdirSync(dir), ['tokens.json']);
  });

  test('replaceJson: a save that fails before its last step leaves the old file byte for byte', { skip: EVERY_FOLDER_OPEN }, (t) => {
    const dir = mkTmp('devkit-replace-json-');
    const file = path.join(dir, 'tokens.json');
    fs.writeFileSync(file, 'the old file\n');
    // The file itself stays writable: only the new file beside it is refused
    fs.chmodSync(dir, 0o500);
    t.after(() => fs.chmodSync(dir, 0o700));

    assert.throws(() => replaceJson(file, { token: 'new' }), { code: 'EACCES' });
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'the old file\n');
  });

  test('no production file writes JSON.stringify to disk but write-json.js', () => {
    const offenders = productionFiles()
      .filter((file) => file !== WRITER && !NOT_JSON_DOCUMENTS.has(path.relative(PACKAGES_DIR, file)))
      .flatMap(stringifiedWrites);

    assert.deepStrictEqual(offenders, [], `route these writes through @omega.js/devkit/write-json:\n${offenders.join('\n')}`);
  });
});
