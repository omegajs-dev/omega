// emptyCores, what a test run calls before it starts a browser or an app: every
// process started after it leaves the Linux kernel no memory to write out when it
// crashes. The setting belongs to the process that calls it, so the Linux case calls
// it in a Node process of its own.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, runOk, writeTree, captureWrites } = require('@omega.js/devkit/test');

const { emptyCores } = require('@omega.js/devkit/test/empty-cores');

const CORE_FILTER = '/proc/self/coredump_filter';
const HAS_FILTER = fs.existsSync(CORE_FILTER);

describe('emptyCores', () => {
  test('a child of a Node process that called it writes no memory to its core', { skip: !HAS_FILTER && `this system has no ${CORE_FILTER}` }, () => {
    const script = `
require(${JSON.stringify(require.resolve('@omega.js/devkit/test/empty-cores'))}).emptyCores();
require('node:child_process').spawnSync('cat', [${JSON.stringify(CORE_FILTER)}], { stdio: 'inherit' });
`;

    assert.strictEqual(runOk(process.execPath, ['-e', script]).trim(), '00000000');
  });

  test('a machine with no core settings is left as it is', { skip: HAS_FILTER && `this system has a ${CORE_FILTER}` }, () => {
    emptyCores();

    assert.strictEqual(fs.existsSync(CORE_FILTER), false, `${CORE_FILTER} was made`);
  });

  // A folder in the file's place refuses the write for every user, root included
  test('a system that blocks the write keeps its setting, is warned, and the launch goes on', (t) => {
    const blocked = path.join(writeTree({ 'coredump_filter/kept': '33' }, 'omega-empty-cores-'), 'coredump_filter');

    const writes = captureWrites(t);
    emptyCores({ file: blocked });

    writes.stop();
    assert.match(writes.stderr.join(''), /crash memory dump/);
    assert.strictEqual(fs.readFileSync(path.join(blocked, 'kept'), 'utf8'), '33');
  });
});
