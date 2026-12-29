/**
 * winback.test.js — the cancel-flow save offer's ONE resolution home.
 *
 * The offer is config-driven per brand and defaults to 50% off the next cycle,
 * so a brand that writes nothing at all still has an offer to make. That default
 * lives HERE and nowhere else: the backend route reads
 * resolveWinbackOffer(Manager.config.payment) and the web build bakes the same
 * call into the client blob, so neither surface carries a second copy of the
 * number.
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const { loadConfig, composeTargetConfig, clientConfig } = require('../../src/index.js');
const { resolveWinbackOffer, WINBACK_OFFER_DEFAULTS } = require('../../src/winback.js');
const { validateConfig, runSchema } = require('../../src/validate.js');
const { SHARED_SCHEMA } = require('../../src/schema.js');
const { ownHome } = require('../lib/_machine-home.js');
const { loadUnderCompany, readUnderCompany } = require('../lib/_under-company.js');

// The minimum a config needs to reach the winback rules rather than dying on
// brand.id / brand.name first.
function brandConfig(payment) {
  return {
    brand: { id: 'acme', name: 'Acme' },
    payment: payment,
    targets: { web: { type: 'web' } },
  };
}

/** A layer whose save offer is this one, or that says nothing of it. */
const offering = (winback) => (winback ? { payment: { winback } } : {});

/** The two shapes of an offer, null for one it does not hold. */
const shapesOf = ({ percent = null, unitAmount = null }) => ({ percent, unitAmount });

const FLAT = { percent: null, unitAmount: 1000 };
const QUARTER = { percent: 25, unitAmount: null };

/** A brand alone on its machine, from its files by their path: its root and the env its loads take. */
function brandAlone(files) {
  const root = writeTree(files, 'omega-config-winback-');

  return { root, ...ownHome({ home: path.join(root, 'home') }) };
}

describe('winback', () => {
  test('a brand that configures nothing gets 50% off the next cycle, once', () => {
    const offer = resolveWinbackOffer(undefined);

    assert.deepStrictEqual(offer, { enabled: true, percent: 50, duration: 'once' });
    assert.deepStrictEqual(offer, { ...WINBACK_OFFER_DEFAULTS });
  });

  test('an empty payment section resolves the same default', () => {
    assert.deepStrictEqual(resolveWinbackOffer({}), { enabled: true, percent: 50, duration: 'once' });
    assert.deepStrictEqual(resolveWinbackOffer({ winback: {} }), { enabled: true, percent: 50, duration: 'once' });
  });

  test('a false at the switch, the section or payment itself turns the offer off, and keeps the numbers readable', () => {
    for (const payment of [{ winback: { enabled: false } }, { winback: false }, false]) {
      assert.deepStrictEqual(resolveWinbackOffer(payment), { enabled: false, percent: 50, duration: 'once' }, `payment: ${JSON.stringify(payment)}`);
    }
  });

  test('a brand percent overrides the default', () => {
    assert.deepStrictEqual(resolveWinbackOffer({ winback: { percent: 25 } }), { enabled: true, percent: 25, duration: 'once' });
  });

  test('a flat offer carries unitAmount ONLY: the absent shape is omitted, never undefined', () => {
    const offer = resolveWinbackOffer({ winback: { unitAmount: 1000 } });

    assert.deepStrictEqual(offer, { enabled: true, unitAmount: 1000, duration: 'once' });
    // Same rule discount-codes.validate() follows: a caller writing this object
    // into Firestore must not carry an undefined field.
    assert.ok(!('percent' in offer), 'a flat offer declares no percent at all');
  });

  test('duration is one cycle unless the brand says otherwise', () => {
    assert.strictEqual(resolveWinbackOffer({ winback: {} }).duration, 'once');
    assert.strictEqual(resolveWinbackOffer({ winback: { duration: 'forever' } }).duration, 'forever');
  });

  test('the resolver never mutates the config it reads', () => {
    const payment = { winback: { percent: 25 } };
    const before = JSON.stringify(payment);

    resolveWinbackOffer(payment);

    assert.strictEqual(JSON.stringify(payment), before);
  });

  test('the schema accepts every winback key a brand may write', () => {
    const errors = runSchema(brandConfig({ winback: { enabled: true, percent: 25, duration: 'forever' } }), SHARED_SCHEMA);

    assert.deepStrictEqual(errors.filter((e) => e.includes('winback')), []);
  });

  test('the schema rejects a percent that is not a percentage', () => {
    const tooLow = runSchema(brandConfig({ winback: { percent: 0 } }), SHARED_SCHEMA);
    const tooHigh = runSchema(brandConfig({ winback: { percent: 101 } }), SHARED_SCHEMA);

    assert.ok(tooLow.some((e) => e.includes('payment.winback.percent')), `expected a percent error, got ${JSON.stringify(tooLow)}`);
    assert.ok(tooHigh.some((e) => e.includes('payment.winback.percent')), `expected a percent error, got ${JSON.stringify(tooHigh)}`);
  });

  test('the schema rejects a fractional percent', () => {
    // The percent is baked into a provider's deterministic coupon id
    // (BEM_WINBACK50_50OFF_ONCE), so 12.5 would mint a DOTTED id — a shape no
    // brand asked for and nothing downstream reads back.
    const errors = runSchema(brandConfig({ winback: { percent: 12.5 } }), SHARED_SCHEMA);

    assert.ok(errors.some((e) => e.includes('payment.winback.percent')), `expected a percent error, got ${JSON.stringify(errors)}`);
  });

  test('the schema rejects a duration the providers cannot build a coupon for', () => {
    const errors = runSchema(brandConfig({ winback: { duration: 'repeating' } }), SHARED_SCHEMA);

    assert.ok(errors.some((e) => e.includes('payment.winback.duration')), `expected a duration error, got ${JSON.stringify(errors)}`);
  });

  // ─── Whose shape wins, from real files ───
  for (const [what, { company, brand, web }, wins] of [
    ['a brand\'s flat sum stands over omega\'s own percentage', { brand: { unitAmount: 1000 } }, FLAT],
    ['a company\'s flat sum stands over omega\'s own percentage', { company: { unitAmount: 1000 } }, FLAT],
    ['a brand\'s flat sum stands over its company\'s percentage', { company: { percent: 25 }, brand: { unitAmount: 1000 } }, FLAT],
    ['a brand\'s percentage stands over its company\'s flat sum', { company: { unitAmount: 1000 }, brand: { percent: 25 } }, QUARTER],
    ['a website\'s flat sum stands over its brand\'s percentage', { brand: { percent: 25 }, web: { unitAmount: 1000 } }, FLAT],
    ['a website\'s percentage stands over its brand\'s flat sum', { brand: { unitAmount: 1000 }, web: { percent: 25 } }, QUARTER],
  ]) {
    test(`${what}, and the other shape is a number nowhere: not in the loaded config, not in the browser's part of it`, () => {
      const config = loadUnderCompany({ company: offering(company), brand: offering(brand), web: offering(web) });

      assert.deepStrictEqual([config, clientConfig(config)].map(({ payment }) => shapesOf(payment.winback)), [wins, wins]);
    });
  }

  test('a flat sum in a brand\'s production overlay stands over the percentage of its base file', () => {
    const { root, env } = brandAlone({
      'config/omega.json5': `{ brand: { id: 'mini', name: 'MiniCo' }, payment: { winback: { percent: 25, duration: 'forever' } }, targets: { web: { type: 'web' } } }`,
      'config/omega.production.json5': '{ payment: { winback: { unitAmount: 1000 } } }',
    });

    const { config, errors } = loadConfig(root, 'web', { env, environment: 'production' });

    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual({ ...shapesOf(config.payment.winback), duration: config.payment.winback.duration }, { ...FLAT, duration: 'forever' });
  });

  test('a flat sum rides a backend\'s upload: the file composed for it loads alone with the same offer', () => {
    const { root, env } = brandAlone({
      'config/omega.json5': `{ brand: { id: 'mini', name: 'MiniCo' }, payment: { winback: { unitAmount: 1000 } }, targets: { backend: { type: 'backend' } } }`,
      'targets/backend/package.json': '{}',
    });
    const { config: composed } = composeTargetConfig(path.join(root, 'targets', 'backend'), 'backend', { env });
    const upload = writeTree({ 'config/omega.json5': JSON.stringify(composed) }, 'omega-config-winback-upload-');

    const { config, errors } = loadConfig(upload, 'backend', { env });

    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(shapesOf(config.payment.winback), FLAT);
  });

  // A coupon is one shape or the other, so two in one file have no honest reading,
  // and a layer above that names one of them does not hide it
  for (const [whose, written] of [
    ['a brand\'s file', { brand: offering({ percent: 25, unitAmount: 1000 }) }],
    ['a company\'s file, under a brand that names one', { company: offering({ percent: 25, unitAmount: 1000 }), brand: offering({ percent: 25 }) }],
  ]) {
    test(`both shapes in ${whose} are refused`, () => {
      const { errors } = readUnderCompany(written);

      assert.strictEqual(errors.length, 1, errors.join(' | '));
      assert.ok(errors[0].includes('payment.winback sets both percent and unitAmount'), errors[0]);
    });
  }

  test('a flat offer that is no whole number is refused by name', () => {
    const { errors } = validateConfig(brandConfig({ winback: { unitAmount: 7.5 } }), { target: 'web' });

    assert.strictEqual(errors.length, 1, errors.join(' | '));
    assert.ok(errors[0].startsWith('config.payment.winback.unitAmount '), errors[0]);
  });

  test('the validator passes a brand that configures one shape', () => {
    assert.deepStrictEqual(validateConfig(brandConfig({ winback: { percent: 50 } }), { target: 'web' }).errors, []);
    assert.deepStrictEqual(validateConfig(brandConfig({ winback: { unitAmount: 1000 } }), { target: 'web' }).errors, []);
    assert.deepStrictEqual(validateConfig(brandConfig({ winback: { enabled: false } }), { target: 'web' }).errors, []);
  });
});
