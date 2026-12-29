/**
 * providers/amounts.test.js: the one way in and the one way out of an amount of
 * money, a whole number in the smallest unit of its currency, how many digits a
 * currency has, and the one sum of a discount code.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { currencyDigits, toUnitAmount, toDecimal, afterDiscount } = require('../../src/amounts.js');

const WITHOUT_CENTS = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];

describe('amounts', () => {
  test('the currencies Stripe counts without cents have no digits, in small letters too', () => {
    for (const currency of WITHOUT_CENTS) {
      assert.deepStrictEqual([currencyDigits(currency), currencyDigits(currency.toLowerCase())], [0, 0], currency);
    }
  });

  test('every other currency has two, the forint and the Colombian peso too, which the computer\'s own list gives none', () => {
    assert.deepStrictEqual(['USD', 'EUR', 'HUF', 'COP', 'usd'].map((currency) => currencyDigits(currency)), [2, 2, 2, 2, 2]);
  });

  test('a decimal becomes the whole number of its currency, as a number and as a text', () => {
    assert.deepStrictEqual([9.99, '9.99', 10, '10.00', 0].map((decimal) => toUnitAmount(decimal, 'USD')), [999, 999, 1000, 1000, 0]);
    assert.strictEqual(toUnitAmount(1000, 'JPY'), 1000);
  });

  test('what is no amount of its currency is refused, the message naming the value and the currency', () => {
    for (const [value, currency, named] of [
      ['9.999', 'USD', '"9.999" is no amount in USD'],
      [9.999, 'USD', '"9.999" is no amount in USD'],
      ['10.5', 'JPY', '"10.5" is no amount in JPY'],
      [10.5, 'JPY', '"10.5" is no amount in JPY'],
      ['', 'USD', '"" is no amount in USD'],
      ['abc', 'USD', '"abc" is no amount in USD'],
      [null, 'USD', '"null" is no amount in USD'],
    ]) {
      assert.throws(() => toUnitAmount(value, currency), { message: named });
    }
  });

  test('a whole number is written out with every digit its currency has', () => {
    assert.deepStrictEqual([999, 1000, 5].map((unitAmount) => toDecimal(unitAmount, 'USD')), ['9.99', '10.00', '0.05']);
    assert.strictEqual(toDecimal(1000, 'JPY'), '1000');
  });

  test('a part of the smallest unit is refused, never rounded away', () => {
    assert.throws(() => toDecimal(9.5, 'USD'), { message: '9.5 is no whole number of USD' });
  });

  test('every whole number up to 200,000 is itself again after the way out and the way in', () => {
    for (let unitAmount = 0; unitAmount <= 200000; unitAmount += 1) {
      const text = toDecimal(unitAmount, 'USD');

      // One look for each, and both forms a payment service or a config can hand back
      if (toUnitAmount(text, 'USD') !== unitAmount || toUnitAmount(Number(text), 'USD') !== unitAmount) {
        assert.fail(`${unitAmount} came back as another number from ${text}`);
      }
    }
  });

  test('a code takes off its share or its flat sum, half a cent goes up, and nothing falls below 0', () => {
    assert.strictEqual(afterDiscount(1999, { percent: 50 }), 1000);
    assert.strictEqual(afterDiscount(999, { percent: 15 }), 849);
    assert.strictEqual(afterDiscount(499, { unitAmount: 1000 }), 0);
  });

  test('no code, and one that is not valid, take nothing off', () => {
    assert.strictEqual(afterDiscount(999, { valid: false, percent: 50 }), 999);
    assert.strictEqual(afterDiscount(999, null), 999);
  });
});
