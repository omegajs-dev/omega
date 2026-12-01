/**
 * Unit tests for @omega.js/config's merge module — the one agnostic deep
 * merge every config layer composes through.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { deepMerge } = require('../src/index.js');

describe('merge', () => {
  test('objects merge recursively, later layers win', () => {
    const result = deepMerge(
      { brand: { id: 'a', name: 'A' }, theme: { id: 'classy' } },
      { brand: { name: 'B' } },
    );

    expect(result).toStrictEqual({ brand: { id: 'a', name: 'B' }, theme: { id: 'classy' } });
  });

  test('arrays replace whole — payment.products never concatenates', () => {
    const result = deepMerge(
      { payment: { products: [{ id: 'basic' }, { id: 'premium' }] } },
      { payment: { products: [{ id: 'ultimate' }] } },
    );

    expect(result.payment.products).toStrictEqual([{ id: 'ultimate' }]);
  });

  test('null replaces, undefined is skipped', () => {
    const result = deepMerge(
      { monitoring: { providers: { sentry: { dsn: 'https://a' } } }, theme: { id: 'classy' } },
      { monitoring: { providers: { sentry: { dsn: null } } }, theme: { id: undefined } },
    );

    expect(result.monitoring.providers.sentry.dsn).toBe(null);
    expect(result.theme.id).toBe('classy');
  });

  test('falsy layers are skipped — optional brand file / target section', () => {
    const result = deepMerge(null, { brand: { id: 'a' } }, undefined, { brand: { name: 'A' } });

    expect(result).toStrictEqual({ brand: { id: 'a', name: 'A' } });
  });

  test('inputs are never mutated and share no references with the result', () => {
    const base = { brand: { id: 'a' }, payment: { products: [{ id: 'basic' }] } };
    const overlay = { brand: { name: 'A' } };

    const result = deepMerge(base, overlay);
    result.brand.id = 'changed';
    result.payment.products[0].id = 'changed';

    expect(base.brand.id).toBe('a');
    expect(base.payment.products[0].id).toBe('basic');
    expect(overlay).toStrictEqual({ brand: { name: 'A' } });
  });
});
