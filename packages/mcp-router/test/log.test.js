/**
 * Log tests — the stdout/stderr split is a PROTOCOL surface, not cosmetics:
 * stdout is the MCP wire and one stray byte on it corrupts the session, so
 * every router utterance must land on stderr with the tagged one-line shape.
 */

const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { log, createLog } = require('../src/lib/log.js');

// The family's one identity tag, docs/shared/logging.md: `[@omega.js/<package>:<module>]`.
const TAG = /^\[@omega\.js\/mcp-router:[a-z][\w-]*(?::[\w-]+)*\] /;

// A written line's message, once the identity tag opens it.
const tagged = (line) => (TAG.test(line) ? line.replace(TAG, '') : null);

/**
 * Capture what log() writes to each stream during fn().
 *
 * @param {object} t - The case's `t`, for restore
 * @param {function} fn - The code under test
 * @returns {{ stderr: string, stdout: string }}
 */
function capture(t, fn) {
  const written = { stderr: '', stdout: '' };
  const originals = { stderr: process.stderr.write, stdout: process.stdout.write };

  process.stderr.write = (chunk) => { written.stderr += chunk; return true; };
  process.stdout.write = (chunk) => { written.stdout += chunk; return true; };
  t.after(() => {
    process.stderr.write = originals.stderr;
    process.stdout.write = originals.stdout;
  });

  fn();

  process.stderr.write = originals.stderr;
  process.stdout.write = originals.stdout;
  return written;
}

describe('log', () => {
  test('a line opens with the family tag and ends with one newline', (t) => {
    const written = capture(t, () => log('info', 'upstream ready'));

    assert.strictEqual(written.stderr.endsWith('\n') && written.stderr.split('\n').length, 2);
    assert.match(tagged(written.stderr), /upstream ready\n$/, `not the family tag: ${written.stderr}`);
  });

  test('nothing ever reaches stdout — that is the MCP wire', (t) => {
    const written = capture(t, () => {
      log('info', 'hello');
      log('warn', 'careful');
      log('error', 'broken');
      log('fatal', 'dead');
    });

    assert.strictEqual(written.stdout, '');
    const lines = written.stderr.split('\n');
    assert.strictEqual(lines.pop(), '', 'every line ends in a newline');
    assert.deepStrictEqual(lines.map((line) => tagged(line) !== null), [true, true, true, true], `untagged: ${lines.join(' | ')}`);
    assert.deepStrictEqual(lines.map((line) => tagged(line).split(' ').pop()), ['hello', 'careful', 'broken', 'dead']);
  });

  test('multiple message parts join with a single space', (t) => {
    const written = capture(t, () => log('warn', 'upstream', 'browser', 'exited', 1));

    assert.match(tagged(written.stderr), /(^| )upstream browser exited 1\n$/, `not the family tag: ${written.stderr}`);
  });

  test('a message-less call still writes one tagged line', (t) => {
    const written = capture(t, () => log('error'));

    assert.strictEqual(written.stderr.split('\n').length, 2, 'one line');
    assert.notStrictEqual(tagged(written.stderr), null, `not the family tag: ${written.stderr}`);
  });

  test("the extension server's sink names its own module: [@omega.js/mcp-router:omega-extension] <level>: ...", (t) => {
    const written = capture(t, () => createLog('omega-extension')('warn', 'socket', 'closed'));

    assert.strictEqual(written.stdout, '');
    assert.strictEqual(written.stderr, '[@omega.js/mcp-router:omega-extension] warn: socket closed\n');
  });
});
