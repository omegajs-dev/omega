/**
 * Test: what validate() hands the rest of the system.
 *
 * `POST /payments/intent` WRITES a validate() result into `payments-intents/{orderId}`,
 * and Firestore refuses a document holding an `undefined` value. So every code in the
 * table carries the ONE shape it has (percent or unitAmount), and no key is undefined: that
 * would turn a discounted checkout into a 500.
 *
 * Each result is written to a project of the case's own on the emulator.
 */
const discountCodes = require('../../dist/omega/libraries/payment/discount-codes.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { ownFirestore } = require('../lib/_own-firestore.js');

const { DISCOUNT_CODES, validate } = discountCodes;

/**
 * Write the document `POST /payments/intent` writes, one intent per `name`, and
 * check that Firestore stored the discount as it was handed over.
 */
async function assertWritable(own, name, discount) {
  const docPath = `payments-intents/_test-discount-${name}`;

  await own.admin.firestore().doc(docPath).set({ discount }, { merge: true })
    .catch((e) => assert.fail(`${name}: the intent route writes this object, and Firestore refused it: ${e.message.split('\n')[0]}`));

  assert.deepStrictEqual((await own.read(docPath)).discount, discount, `${name} is stored whole`);
}

describe('Discount codes: the validate() contract', () => {
  test('the-table-is-not-empty-so-this-suite-covers-something', async () => {
    assert.ok(Object.keys(DISCOUNT_CODES).length > 1, 'Several codes should be seeded');
  });

  test('every-code-validates-into-a-firestore-writable-object', async () => {
    const own = await ownFirestore();

    for (const code of Object.keys(DISCOUNT_CODES)) {
      const result = validate(code);

      assert.strictEqual(result.valid, true, `${code} should validate (eligibility is skipped with no user)`);
      await assertWritable(own, code, result);
    }
  });

  test('a-validated-code-carries-only-the-shape-it-has', async () => {
    for (const [code, entry] of Object.entries(DISCOUNT_CODES)) {
      const result = validate(code);

      if (entry.percent !== undefined) {
        assert.strictEqual(result.percent, entry.percent, `${code} should report its percent`);
        assert.strictEqual('unitAmount' in result, false, `${code} is percent-based: it must not carry an amount key at all`);
      } else {
        assert.strictEqual(result.unitAmount, entry.unitAmount, `${code} should report its amount`);
        assert.strictEqual('percent' in result, false, `${code} is amount-based: it must not carry a percent key at all`);
      }

      for (const [key, value] of Object.entries(result)) {
        assert.notStrictEqual(value, undefined, `${code}.${key} is undefined, and Firestore refuses the whole document`);
      }
    }
  });

  test('every-table-entry-declares-exactly-one-shape', async () => {
    // The readers downstream branch on the shape (the providers' coupon
    // params, the order email's promo line), so a code carrying both, or
    // neither, has no defined meaning at any of them.
    for (const [code, entry] of Object.entries(DISCOUNT_CODES)) {
      const shapes = [entry.percent, entry.unitAmount].filter((v) => v !== undefined);

      assert.strictEqual(shapes.length, 1, `${code} should declare exactly one of percent/unitAmount, found ${shapes.length}`);
      assert.ok(shapes[0] > 0, `${code}'s discount should be a positive number`);
    }
  });

  test('a-refused-code-is-writable-too', async () => {
    // The route only persists a VALID result today, but the invalid shape is
    // one object away from the same write path
    await assertWritable(await ownFirestore(), 'NOT-A-REAL-CODE', validate('NOT-A-REAL-CODE'));
  });
});
