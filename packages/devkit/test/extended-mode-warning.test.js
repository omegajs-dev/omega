// Unit tests for src/test/extended-mode-warning.js — the SSOT headline every
// framework prints when TEST_EXTENDED_MODE is on.
//
// The whole point of the shared module is that the WARNING reads identically
// on every surface while each framework supplies its own blast-radius lines,
// so the headline text and the headline-first order are the contract.

const { describe, test, expect } = require('@omega.js/devkit/test');
const { makeExtendedModeWarning } = require('../src/test/extended-mode-warning');

const HEADLINE = '⚠️⚠️⚠️  WARNING: TEST_EXTENDED_MODE IS TRUE  ⚠️⚠️⚠️';

describe('extended-mode-warning', () => {
  test('the shared headline leads, framework detail lines follow in order', () => {
    const lines = makeExtendedModeWarning([
      'Real emails will be sent through SendGrid.',
      'Real AI provider calls will be billed.',
    ]);

    expect(lines).toStrictEqual([
      HEADLINE,
      'Real emails will be sent through SendGrid.',
      'Real AI provider calls will be billed.',
    ]);
  });

  test('the headline stands alone when a framework supplies no detail', () => {
    expect(makeExtendedModeWarning([])).toStrictEqual([HEADLINE]);
  });

  test('every framework gets the SAME headline, whatever it passes', () => {
    const web = makeExtendedModeWarning(['web detail']);
    const backend = makeExtendedModeWarning(['backend detail one', 'backend detail two']);

    expect(web[0]).toBe(backend[0]);
  });

  test('the caller array is never mutated — a fresh array comes back', () => {
    const detail = ['only line'];
    const lines = makeExtendedModeWarning(detail);

    expect(detail).toStrictEqual(['only line']);
    expect(lines).not.toBe(detail);
  });
});
