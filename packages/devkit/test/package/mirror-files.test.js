/**
 * mirror-files tests: a folder made equal to a set of files with as few writes as it takes.
 * The docs the manager ships and a backend's `dist/` both reach disk through it, and what
 * watches such a folder hears of a file only when that file is another one.
 */

const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');

const { mirrorFiles } = require('../../src/mirror-files.js');

const PAST = new Date('2020-01-01T00:00:00Z');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);

// What a folder may hold beside the set: a backend's `dist/` keeps its packages and its logs
const KEEP = [/^node_modules$/, /\.log$/];

/** Every file and folder in <dir>, as paths from it. */
const entriesOf = (dir) => fs.readdirSync(dir, { recursive: true }).map((entry) => entry.split(path.sep).join('/')).sort();

describe('a folder made equal to a set of files', () => {
  test('it-holds-the-set-and-what-is-kept-writes-what-differs-alone-and-nothing-the-second-time', () => {
    const dir = writeTree({
      'same.txt': 'same',
      'changed.txt': 'old',
      'gone/deep/old.txt': 'old',
      'node_modules/pkg/index.js': 'kept',
      'emulator.log': 'kept',
    }, 'mirror-files-');
    fs.utimesSync(path.join(dir, 'same.txt'), PAST, PAST);
    const files = { 'same.txt': Buffer.from('same'), 'changed.txt': Buffer.from('new'), 'added/deep/picture.png': PNG };

    const { written, removed } = mirrorFiles(dir, files, { keep: KEEP });

    assert.deepStrictEqual([[...written].sort(), removed], [['added/deep/picture.png', 'changed.txt'], ['gone/deep/old.txt']]);
    assert.deepStrictEqual(entriesOf(dir), [
      'added', 'added/deep', 'added/deep/picture.png', 'changed.txt', 'emulator.log',
      'node_modules', 'node_modules/pkg', 'node_modules/pkg/index.js', 'same.txt',
    ], 'the folder that got empty is gone too');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'changed.txt'), 'utf8'), 'new');
    assert.ok(fs.readFileSync(path.join(dir, 'added/deep/picture.png')).equals(PNG));
    assert.strictEqual(fs.statSync(path.join(dir, 'same.txt')).mtimeMs, PAST.getTime());

    assert.deepStrictEqual(mirrorFiles(dir, files, { keep: KEEP }), { written: [], removed: [] });
  });

  test('a-file-takes-the-place-of-a-folder-and-a-folder-that-of-a-file', () => {
    const dir = writeTree({ jobs: 'a file', 'routes/ping.js': 'in a folder' }, 'mirror-files-');

    mirrorFiles(dir, { 'jobs/daily.js': Buffer.from('in a folder now'), routes: Buffer.from('a file now') }, { keep: [] });

    assert.deepStrictEqual(entriesOf(dir), ['jobs', 'jobs/daily.js', 'routes']);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'routes'), 'utf8'), 'a file now');
  });
});
