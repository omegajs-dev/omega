// Unit tests for src/test/extended-mode-warning.js — the SSOT headline every
// framework prints when TEST_EXTENDED_MODE is on.
//
// The whole point of the shared module is that the WARNING reads identically
// on every surface while each framework supplies its own blast-radius lines,
// so the headline text and the headline-first order are the contract.

const assert = require('node:assert/strict');
const { describe, test, applyEnv, ownEnv, changedEnvNames } = require('@omega.js/devkit/test');
const { makeExtendedModeWarning, startExtendedMode } = require('../../../src/test/extended-mode-warning');

// The run this file sits in may be extended itself; cleared once for the file's whole process.
applyEnv(['TEST_EXTENDED_MODE']);

const HEADLINE = '⚠️⚠️⚠️  WARNING: TEST_EXTENDED_MODE IS TRUE  ⚠️⚠️⚠️';

describe('extended-mode-warning', () => {
  test('the shared headline leads, framework detail lines follow in order', () => {
    const lines = makeExtendedModeWarning([
      'Real emails will be sent through SendGrid.',
      'Real AI provider calls will be billed.',
    ]);

    assert.deepStrictEqual(lines, [
      HEADLINE,
      'Real emails will be sent through SendGrid.',
      'Real AI provider calls will be billed.',
    ]);
  });

  test('the headline stands alone when a framework supplies no detail', () => {
    assert.deepStrictEqual(makeExtendedModeWarning([]), [HEADLINE]);
  });

  test('with no lines passed, the one generic detail line follows the headline', () => {
    assert.deepStrictEqual(makeExtendedModeWarning(), [HEADLINE, 'Suites call REAL external services instead of skipping them.']);
  });

  test('every framework gets the SAME headline, whatever it passes', () => {
    const web = makeExtendedModeWarning(['web detail']);
    const backend = makeExtendedModeWarning(['backend detail one', 'backend detail two']);

    assert.strictEqual(web[0], backend[0]);
  });

  test('the caller array is never mutated — a fresh array comes back', () => {
    const detail = ['only line'];
    const lines = makeExtendedModeWarning(detail);

    assert.deepStrictEqual(detail, ['only line']);
    assert.notStrictEqual(lines, detail);
  });
});

describe('startExtendedMode', () => {
  test('sets the flag on the env it is handed, hands each line to warn, and leaves process.env as it was', () => {
    const env = ownEnv();
    const before = { ...process.env };
    const warned = [];

    startExtendedMode((line) => warned.push(line), ['Real pages are fetched.'], { env });

    assert.strictEqual(env.TEST_EXTENDED_MODE, 'true');
    assert.deepStrictEqual(warned, [HEADLINE, 'Real pages are fetched.']);
    assert.deepStrictEqual(changedEnvNames(before), []);
  });

  test('with no env handed to it, sets the flag on process.env', () => {
    startExtendedMode(() => {});

    assert.strictEqual(process.env.TEST_EXTENDED_MODE, 'true');
  });
});
