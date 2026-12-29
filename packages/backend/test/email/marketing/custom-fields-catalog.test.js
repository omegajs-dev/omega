/**
 * What a provider PROVISIONS and what its contact sync WRITES are one list:
 * `fieldsForProvider()`, the catalog (FIELDS) less the fields the provider's
 * row stores natively. SendGrid keeps first/last name in its reserved contact
 * columns, so a native field is never provisioned AND never written.
 *
 * Plain-node: the real catalog and `resolveFieldValues()` over a user doc that
 * fills EVERY field, and the real `buildFields()` of both providers, with
 * SendGrid's field_definitions call stubbed with `stubModule`.
 */
const {
  FIELDS,
  fieldsForProvider,
  resolveFieldValues,
} = require('../../../dist/omega/libraries/email/constants.js');
const omega = require('../../../dist/omega/index.js');
const beehiivProvider = require('../../../dist/omega/libraries/email/providers/beehiiv.js');
const assert = require('node:assert/strict');
const { describe, test, captureConsole, stubModule } = require('@omega.js/backend/test');

const CONFIG = { brand: { id: 'acme' } };

// SendGrid holds these two in its reserved contact columns (addContact writes
// them natively), so they are native to SendGrid alone.
const SENDGRID_RESERVED = ['user_personal_name_first', 'user_personal_name_last'];

// A user doc that fills every 'user' and 'resolved' path in FIELDS — anything
// left null drops out of resolveFieldValues() and would hide a real gap.
const USER_DOC = {
  auth: { uid: 'uid_1', email: 'buyer@gmail.com' },
  personal: {
    name: { first: 'Ada', last: 'Lovelace' },
    company: { name: 'Analytical Engines' },
    location: { country: 'US' },
  },
  metadata: {
    created: { timestamp: '2026-01-02T03:04:05.000Z' },
    updated: { timestamp: '2026-08-30T03:04:05.000Z' },
  },
  subscription: {
    status: 'active',
    plan: { id: 'pro' },
    trial: { claimed: true },
    payment: {
      provider: 'stripe',
      frequency: 'monthly',
      unitAmount: 999,
      currency: 'USD',
      updatedBy: { date: { timestamp: '2026-08-01T00:00:00.000Z' } },
    },
  },
  attribution: { last: { tags: { utm_source: 'newsletter' } } },
};

const FIELD_DEFINITIONS_URL = 'https://api.sendgrid.com/v3/marketing/field_definitions';
const FETCH_PATH = require.resolve('wonderful-fetch');
const SENDGRID_PATH = require.resolve('../../../dist/omega/libraries/email/providers/sendgrid.js');

/**
 * A SendGrid field_definitions response for the catalog's SendGrid view — every
 * field OMEGA provisions has an ID, so anything buildFields() reports unmapped
 * can only be a native field.
 */
function fieldDefinitions() {
  return {
    custom_fields: fieldsForProvider('sendgrid').map((name, index) => ({ id: `e${index + 1}_T`, name })),
  };
}

/**
 * Run against a FRESH sendgrid.js whose network call is stubbed in the require
 * cache (the provider captures `wonderful-fetch` at module load, so the module
 * has to be re-required behind the stub). Both cache entries are restored
 * afterwards, so a leaked stub cannot poison a later case in this file; the
 * case's `console.warn` lines are recorded for the rest of the case.
 */
async function withSendgrid(t, run) {
  const originalSendgridEntry = require.cache[SENDGRID_PATH];
  const originalConfig = omega.config;

  const unstubFetch = stubModule(FETCH_PATH, async (url) => {
    assert.strictEqual(url, FIELD_DEFINITIONS_URL, `buildFields only reads field definitions, got ${url}`);

    return fieldDefinitions();
  });

  delete require.cache[SENDGRID_PATH];
  omega.config = CONFIG;
  const warns = captureConsole(t, ['warn']);

  try {
    return await run(require(SENDGRID_PATH), warns);
  } finally {
    omega.config = originalConfig;

    if (originalSendgridEntry) {
      require.cache[SENDGRID_PATH] = originalSendgridEntry;
    } else {
      delete require.cache[SENDGRID_PATH];
    }

    unstubFetch();
  }
}

/** Run with omega.config pinned — buildFields resolves 'config' fields off it. */
function withConfig(run) {
  const originalConfig = omega.config;

  omega.config = CONFIG;

  try {
    return run();
  } finally {
    omega.config = originalConfig;
  }
}

describe('Marketing custom-field catalog ↔ provider sync agreement', () => {
  test('the SendGrid catalog covers every synced field except the two SendGrid holds natively', () => {
    const provisioned = fieldsForProvider('sendgrid');
    const synced = Object.keys(resolveFieldValues(USER_DOC, CONFIG));

    const unprovisioned = synced.filter((name) => !provisioned.includes(name));

    assert.deepStrictEqual(unprovisioned, SENDGRID_RESERVED, `Only SendGrid's reserved name columns may sit outside the custom-field catalog, got ${unprovisioned.join(', ')}`);
    assert.strictEqual(synced.length, Object.keys(FIELDS).length, `The doc populates the whole catalog, got ${synced.length} of ${Object.keys(FIELDS).length}`);
  });

  test('the name fields stay out of SendGrid\'s custom-field lane and still resolve for the providers that need them', () => {
    const provisioned = fieldsForProvider('sendgrid');
    const values = resolveFieldValues(USER_DOC, CONFIG);

    for (const name of SENDGRID_RESERVED) {
      assert.ok(!provisioned.includes(name), `${name} is not provisioned as a SendGrid custom field`);
      assert.ok(name in values, `${name} still resolves: Beehiiv provisions it, and addContact reads it`);
    }

    assert.strictEqual(values.user_personal_name_first, 'Ada');
    assert.strictEqual(values.user_personal_name_last, 'Lovelace');
  });

  test('Beehiiv keeps its own view of the same catalog, less the fields it tracks natively', () => {
    const beehiiv = fieldsForProvider('beehiiv');

    assert.ok(!beehiiv.includes('user_personal_country'), 'Beehiiv tracks country natively');
    assert.ok(!beehiiv.includes('user_attribution_utm_source'), 'Beehiiv tracks utm_source natively');
    assert.ok(beehiiv.includes('user_personal_name_first'), 'Beehiiv still needs the name fields');
  });

  test('SendGrid buildFields writes only the catalog\'s SendGrid view: a native field is never written and never warns', async (t) => {
    await withSendgrid(t, async (sendgrid, warns) => {
      const definitions = fieldDefinitions().custom_fields;
      const idByName = Object.fromEntries(definitions.map((field) => [field.name, field.id]));
      const fields = await sendgrid.buildFields(USER_DOC);

      for (const name of SENDGRID_RESERVED) {
        assert.ok(!(name in idByName), `${name} has no SendGrid custom field to write to`);
      }

      const writtenNames = Object.keys(fields).map((id) => definitions.find((field) => field.id === id).name);

      assert.deepStrictEqual(writtenNames.filter((name) => SENDGRID_RESERVED.includes(name)), [], `A native field must never be written, got ${writtenNames.join(', ')}`);
      assert.deepStrictEqual(writtenNames.sort(), Object.keys(resolveFieldValues(USER_DOC, CONFIG)).filter((name) => name in idByName).sort(), 'Every field the catalog provisions for SendGrid is written');
      assert.deepStrictEqual(warns, [], `No unmapped-field warn may fire, got: ${warns.join(' | ')}`);
    });
  });

  test('Beehiiv buildFields writes only the catalog\'s Beehiiv view — country and utm_source are never sent', () => {
    withConfig(() => {
      const fields = beehiivProvider.buildFields(USER_DOC);
      const displays = fields.map((field) => field.name);

      for (const name of ['user_personal_country', 'user_attribution_utm_source']) {
        assert.ok(!displays.includes(FIELDS[name].display), `${name} is native to Beehiiv and must never be written, got ${displays.join(', ')}`);
      }

      assert.deepStrictEqual(displays.sort(), fieldsForProvider('beehiiv')
          .filter((name) => name in resolveFieldValues(USER_DOC, CONFIG))
          .map((name) => FIELDS[name].display)
          .sort(), 'Every field the catalog provisions for Beehiiv is written');
    });
  });

  // A person reads this field in a mail, and types numbers against it in a dashboard
  test('both are told what somebody pays as a number with decimals, Beehiiv as the text it takes', async (t) => {
    const { id } = fieldDefinitions().custom_fields.find(({ name }) => name === 'user_subscription_payment_price');

    const atSendgrid = await withSendgrid(t, async (sendgrid) => (await sendgrid.buildFields(USER_DOC))[id]);
    const atBeehiiv = withConfig(() => beehiivProvider.buildFields(USER_DOC).find(({ name }) => name === 'Payment Price').value);

    assert.deepStrictEqual({ atSendgrid, atBeehiiv }, { atSendgrid: 9.99, atBeehiiv: '9.99' });
  });
});
