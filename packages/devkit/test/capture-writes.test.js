/**
 * `captureWrites(t)` from the door: every string a case writes to stdout or
 * stderr is kept, one entry per write, and printed nowhere, until `stop()` or
 * the case's end; a Buffer on stdout, the runner's frame shape, still reaches
 * the real writer. That last case runs a scratch suite in a child of its own,
 * whose stdout is no result pipe, and reads what reached it.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, mkTmp, run, describeRun, captureWrites } = require('@omega.js/devkit/test');

const DOOR = require.resolve('@omega.js/devkit/test');

// A suite whose case writes a kept string and a frame-shaped Buffer to stdout under a capture.
const bufferSuite = `
const assert = require('node:assert/strict');
const { test, captureWrites } = require(${JSON.stringify(DOOR)});
test('a Buffer on stdout passes through', (t) => {
  const writes = captureWrites(t);
  process.stdout.write('kept-marker\\n');
  process.stdout.write(Buffer.from('frame-marker\\n'));
  writes.stop();
  assert.deepStrictEqual(writes.stdout, ['kept-marker\\n']);
});
`;

describe('captureWrites', () => {
  test('keeps each string written to stdout and stderr, per stream and in order, with the mocked writers installed', (t) => {
    const writes = captureWrites(t);
    process.stdout.write('one\n');
    process.stderr.write('two\n');
    process.stdout.write('three\n');
    writes.stop();

    assert.deepStrictEqual(writes.stdout, ['one\n', 'three\n']);
    assert.deepStrictEqual(writes.stderr, ['two\n']);
  });

  test('the writers it answers are the ones installed, and stop() puts the real ones back', (t) => {
    const realStdout = process.stdout.write;
    const realStderr = process.stderr.write;
    const writes = captureWrites(t);

    assert.strictEqual(process.stdout.write, writes.writers.stdout);
    assert.strictEqual(process.stderr.write, writes.writers.stderr);
    writes.stop();
    assert.strictEqual(process.stdout.write, realStdout);
    assert.strictEqual(process.stderr.write, realStderr);
  });

  test('a Buffer written to stdout reaches the real writer and is not kept', () => {
    const file = path.join(mkTmp('omega-capture-writes-'), 'suite.test.js');
    fs.writeFileSync(file, bufferSuite);

    const result = run(process.execPath, [file], { env: { ...process.env, NODE_TEST_CONTEXT: undefined } });

    assert.strictEqual(result.status, 0, describeRun(result));
    assert.ok(result.stdout.includes('frame-marker'), result.output);
    assert.ok(!result.output.includes('kept-marker'), result.output);
  });
});
