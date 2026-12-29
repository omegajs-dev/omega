/**
 * How a price is written, for every page and for the build: `priceText` a bare
 * number, `moneyText` an amount with its currency's sign, `discountText` what a
 * discount takes off, and `currencySign` the sign alone. A receipt keeps its
 * cents, and a price card drops `.00`.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { priceText, moneyText, discountText, currencySign } = require('../../../src/modules/price-text.js');

describe('price-text', () => {
  test('priceText writes commas, and two decimals only where there are cents', () => {
    assert.deepStrictEqual([750, 1000, 199000, 123450].map((unitAmount) => priceText(unitAmount, 'USD')), ['7.50', '10', '1,990', '1,234.50']);
    assert.strictEqual(priceText(1000, 'JPY'), '1,000');
  });

  test('moneyText writes an amount with its currency\'s sign, and as many decimals as that currency has', () => {
    assert.deepStrictEqual([750, 1000, 199000].map((unitAmount) => moneyText(unitAmount, 'USD')), ['$7.50', '$10.00', '$1,990.00']);
    assert.deepStrictEqual(['EUR', 'CHF', 'JPY'].map((currency) => moneyText(1000, currency)), ['€10.00', 'CHF\u00a010.00', '¥1,000']);
  });

  test('moneyText writes the cents of a currency the computer\'s own list gives none', () => {
    assert.strictEqual(moneyText(999, 'HUF'), 'HUF\u00a09.99');
  });

  test('moneyText in its short form leaves the cents out of a whole amount alone', () => {
    assert.deepStrictEqual([199000, 750].map((unitAmount) => moneyText(unitAmount, 'EUR', { isShort: true })), ['€1,990', '€7.50']);
  });

  test('moneyText takes a currency code in small letters', () => {
    assert.strictEqual(moneyText(1000, 'eur'), '€10.00');
  });

  test('moneyText writes nothing for an amount that is no number', () => {
    assert.deepStrictEqual([undefined, null, NaN].map((unitAmount) => moneyText(unitAmount, 'EUR')), ['', '', '']);
  });

  test('discountText writes what a discount takes off, a percentage or an amount in the currency it is given', () => {
    assert.strictEqual(discountText({ percent: 20 }, 'EUR'), '20%');
    assert.deepStrictEqual(['EUR', 'USD', 'JPY'].map((currency) => discountText({ unitAmount: 1000 }, currency)), ['€10.00', '$10.00', '¥1,000']);
  });

  test('currencySign is the sign alone', () => {
    assert.deepStrictEqual(['EUR', 'USD'].map((currency) => currencySign(currency)), ['€', '$']);
  });
});
