/**
 * Log tests: the stdout/stderr split is a PROTOCOL surface, not cosmetics.
 * stdout is the MCP wire and one stray byte on it corrupts the session, so
 * every router utterance must land on stderr with the tagged one-line shape.
 */

const assert = require('node:assert/strict');
const { describe, test, captureWrites } = require('@omega.js/devkit/test');

const { log, createLog } = require('../../src/lib/log.js');

// The family's one identity tag, docs/shared/logging.md: `[@omega.js/<package>:<module>]`.
const TAG = /^\[@omega\.js\/mcp-router:[a-z][\w-]*(?::[\w-]+)*\] /;

// A written line's message, once the identity tag opens it.
const tagged = (line) => (TAG.test(line) ? line.replace(TAG, '') : null);

describe('log', () => {
  test('a line opens with the family tag and ends with one newline', (t) => {
    const writes = captureWrites(t);
    log('info', 'upstream ready');
    writes.stop();
    const stderr = writes.stderr.join('');

    assert.strictEqual(stderr.endsWith('\n') && stderr.split('\n').length, 2);
    assert.match(tagged(stderr), /upstream ready\n$/, `not the family tag: ${stderr}`);
  });

  test('nothing ever reaches stdout, which is the MCP wire', (t) => {
    const writes = captureWrites(t);
    log('info', 'hello');
    log('warn', 'careful');
    log('error', 'broken');
    log('fatal', 'dead');
    writes.stop();

    assert.deepStrictEqual(writes.stdout, []);
    const lines = writes.stderr.join('').split('\n');
    assert.strictEqual(lines.pop(), '', 'every line ends in a newline');
    assert.deepStrictEqual(lines.map((line) => tagged(line) !== null), [true, true, true, true], `untagged: ${lines.join(' | ')}`);
    assert.deepStrictEqual(lines.map((line) => tagged(line).split(' ').pop()), ['hello', 'careful', 'broken', 'dead']);
  });

  test('multiple message parts join with a single space', (t) => {
    const writes = captureWrites(t);
    log('warn', 'upstream', 'browser', 'exited', 1);
    writes.stop();
    const stderr = writes.stderr.join('');

    assert.match(tagged(stderr), /(^| )upstream browser exited 1\n$/, `not the family tag: ${stderr}`);
  });

  test('a message-less call still writes one tagged line', (t) => {
    const writes = captureWrites(t);
    log('error');
    writes.stop();
    const stderr = writes.stderr.join('');

    assert.strictEqual(stderr.split('\n').length, 2, 'one line');
    assert.notStrictEqual(tagged(stderr), null, `not the family tag: ${stderr}`);
  });

  test("the extension server's sink names its own module: [@omega.js/mcp-router:omega-extension] <level>: ...", (t) => {
    const writes = captureWrites(t);
    createLog('omega-extension')('warn', 'socket', 'closed');
    writes.stop();

    assert.deepStrictEqual(writes.stdout, []);
    assert.strictEqual(writes.stderr.join(''), '[@omega.js/mcp-router:omega-extension] warn: socket closed\n');
  });
});
