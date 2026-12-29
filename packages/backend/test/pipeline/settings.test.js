/**
 * Test: helpers/schema.js (the ONE schema adapter) and services/settings.js
 * (the request service that loads a route's schema and runs it)
 *
 * - The reference schema (schemas/test/schema/post.js) against hard-coded output.
 * - The vocabulary: a sent value of the wrong type is refused and the author's default
 *   coerces, `enum`, `pattern` and a `min` length refuse, and a malformed declaration throws.
 * - The service: method file first, then index.js, and one case per split kind.
 *
 * Schema files are written to a real temp dir and loaded through the real require.
 */
const Settings = require('../../dist/omega/services/settings.js');
const { validate, pathParams, sentFields, toJsonSchema } = require('../../dist/omega/helpers/schema.js');
const { User } = require('../../dist/omega/helpers/account.js');
const { FRAMEWORK_SCHEMAS_DIR } = require('../../dist/omega/framework-dirs.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const referenceSchema = loadHandler(require.resolve('../../dist/omega/schemas/test/schema/post.js'));
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');
const Context = require('../../dist/omega/context.js');
const { ownOmega } = require('../lib/_own-omega.js');
const { serveOnce } = require('../lib/_handler-cases.js');

const basicUser = new User({ auth: { uid: 'basic-uid' } });
const premiumUser = new User({ auth: { uid: 'premium-uid' }, subscription: { product: { id: 'pro' }, status: 'active' } });

const omega = ownOmega();

/** A real, signed-out ctx on this request. */
function makeCtx(request) {
  return new Context(omega, { req: { method: 'POST', body: {}, query: {}, path: '', headers: {}, ...request } });
}

// Write a schema tree ({ 'relative/path': source }) into a fresh temp dir
const schemaDir = (files) => writeTree(files, 'omega-backend-settings-');

// The thrown error of fn, or undefined
function thrownBy(fn) {
  try {
    fn();
  } catch (e) {
    return e;
  }
}

// Validate a one-field declaration and return the field's value (or the refusal)
function one(field, input) {
  const { data, error } = validate({ v: field }, typeof input === 'undefined' ? {} : { v: input });

  return error ? `refused: ${error}` : data.v;
}

const NAME_SCHEMA = 'export default () => ({ name: { type: \'string\', default: \'%LABEL%\' } });';

const FULL_INPUT = {
  requiredField: 'provided', stringField: 'custom', numberField: '77', booleanField: 'false',
  arrayField: 'x,y', objectField: { custom: 1 }, minNumber: -5, maxNumber: 500,
  clampedNumber: 200, maxLengthString: 'way-too-long-for-limit', maxLengthArray: [1, 2, 3, 4, 5],
  tags: 'alpha,beta-long,c,d', planBasedLimit: 500, multiType: 123, anyType: { deep: [1] },
  mode: 'full', zip: '12345', cleanedString: 'a@b!1', cleanedFunction: '  UP  ',
  nested: { level1: 'set', evil: 1 }, forcedValue: 'try-to-override', premiumOnlyField: 'sneak', evil: 'strip',
};

const DEFAULTS = {
  stringField: 'default-string', numberField: 42, booleanField: false, arrayField: ['a', 'b', 'c'],
  objectField: { key: 'value' }, requiredField: 'x', conditionalRequired: '', userBasedDefault: 'basic-uid',
  forcedValue: 'always-this-value', minNumber: 5, maxNumber: 50, clampedNumber: 50, maxLengthString: '',
  maxLengthArray: [], tags: [], planBasedLimit: 10, multiType: 'default', anyType: null, mode: 'quick', zip: '',
  cleanedString: '', cleanedFunction: '', nested: { level1: 'nested-default' },
};

describe('The schema adapter and the Settings service', () => {
  // ─── The reference case ───
  test('reference-schema-full-input', async () => {
    const { data } = validate(referenceSchema({ user: basicUser }), FULL_INPUT);

    assert.match(data.functionDefault, /^generated-\d+$/);
    delete data.functionDefault;

    assert.deepStrictEqual(data, {
      stringField: 'custom', numberField: 77, booleanField: false, arrayField: ['x', 'y'],
      objectField: { custom: 1 }, requiredField: 'provided', conditionalRequired: '', userBasedDefault: 'basic-uid',
      forcedValue: 'always-this-value', minNumber: 1, maxNumber: 100, clampedNumber: 100, maxLengthString: 'way-too-lo',
      maxLengthArray: [1, 2, 3], tags: ['alpha', 'beta-', 'c'], planBasedLimit: 100, multiType: 123, anyType: { deep: [1] },
      mode: 'full', zip: '12345', cleanedString: 'ab1', cleanedFunction: 'up', nested: { level1: 'set' },
    });
  });

  test('reference-schema-empty-and-defaults-only-input', async () => {
    const empty = validate(referenceSchema({ user: basicUser }), {});
    assert.deepStrictEqual(empty, { error: 'Required key {requiredField} is missing in settings' });

    const { data } = validate(referenceSchema({ user: basicUser }), { requiredField: 'x' });
    delete data.functionDefault;
    assert.deepStrictEqual(data, DEFAULTS);

    // Object defaults are clones: a request never mutates the declaration's
    const declaration = referenceSchema({ user: basicUser });
    validate(declaration, { requiredField: 'x' }).data.objectField.mutated = true;
    assert.deepStrictEqual(validate(declaration, { requiredField: 'x' }).data.objectField, { key: 'value' });
  });

  // ─── The vocabulary: a sent value is kept, converted from a legal string form, or refused ───
  test('a-sent-number-is-kept-or-converted-from-plain-decimal-text-and-otherwise-refused', async () => {
    const field = { type: 'number', default: 5 };

    assert.strictEqual(one(field, 7), 7);
    assert.strictEqual(one(field, '42'), 42);
    assert.strictEqual(one(field, ' 2.5 '), 2.5);
    assert.strictEqual(one(field, '-1'), -1);
    assert.strictEqual(one(field, '.5'), 0.5);

    for (const sent of ['abc', '', '5px', '1e3', '0x10', '0b1', '0o7', '+5', '5.', '.', 'Infinity', '9'.repeat(400), true, null, {}, [], NaN]) {
      assert.strictEqual(one(field, sent), 'refused: Invalid settings {v}: must be a number', `${String(sent)} is refused`);
    }
  });

  test('a-sent-string-is-kept-or-converted-from-a-finite-number-and-otherwise-refused', async () => {
    assert.strictEqual(one({ type: 'string', default: 'd' }, 'x'), 'x');
    assert.strictEqual(one({ type: 'string', default: 'd' }, 5), '5');

    for (const sent of [true, null, {}, [], Infinity]) {
      assert.strictEqual(one({ type: 'string', default: 'd' }, sent), 'refused: Invalid settings {v}: must be a string', `${String(sent)} is refused`);
    }
  });

  test('a-sent-boolean-is-kept-or-converted-from-its-four-string-forms-and-otherwise-refused', async () => {
    const field = { type: 'boolean', default: true };

    assert.strictEqual(one(field, false), false);
    assert.strictEqual(one(field, 'true'), true);
    assert.strictEqual(one(field, '1'), true);
    assert.strictEqual(one(field, 'false'), false);
    assert.strictEqual(one(field, '0'), false);

    for (const sent of ['yes', 1, null, {}, []]) {
      assert.strictEqual(one(field, sent), 'refused: Invalid settings {v}: must be a boolean', `${String(sent)} is refused`);
    }
  });

  test('a-sent-array-is-kept-or-split-from-a-string-and-otherwise-refused', async () => {
    const field = { type: 'array', default: ['d'] };

    assert.deepStrictEqual(one(field, [1, 'x']), [1, 'x']);
    assert.deepStrictEqual(one(field, 'a, b,,c'), ['a', 'b', 'c']);
    assert.deepStrictEqual(one(field, ''), []);

    for (const sent of [5, true, {}, null]) {
      assert.strictEqual(one(field, sent), 'refused: Invalid settings {v}: must be an array', `${String(sent)} is refused`);
    }
  });

  test('an-open-object-keeps-whatever-typeof-calls-an-object-and-refuses-the-rest', async () => {
    const field = { type: 'object', default: {} };

    assert.deepStrictEqual(one(field, { a: 1 }), { a: 1 });
    assert.deepStrictEqual(one(field, [1, 2]), [1, 2], 'an array is an object (typeof)');
    assert.strictEqual(one(field, null), null);

    for (const sent of ['x', 5, true]) {
      assert.strictEqual(one(field, sent), 'refused: Invalid settings {v}: must be an object', `${String(sent)} is refused`);
    }
  });

  test('a-declared-object-refuses-a-non-object-naming-itself-never-its-nested-keys', async () => {
    const declaration = { address: { type: 'object', default: {}, fields: { zip: { type: 'string', required: true } } } };

    for (const sent of ['garbage', [], null]) {
      assert.strictEqual(validate(declaration, { address: sent }).error, 'Invalid settings {address}: must be an object', `${String(sent)} is refused`);
    }

    assert.strictEqual(validate(declaration, { address: { zip: true } }).error, 'Invalid settings {address.zip}: must be a string', 'a nested key is judged by its own path');
  });

  test('any-keeps-every-sent-value', async () => {
    for (const sent of ['s', 5, true, null, [1], { a: 1 }]) {
      assert.deepStrictEqual(one({ type: 'any', default: null }, sent), sent);
    }
  });

  test('a-type-list-keeps-a-member-match-converts-through-the-first-member-that-can-and-otherwise-refuses', async () => {
    const field = { type: ['string', 'number'], default: 'fallback' };

    assert.strictEqual(one(field, 'kept'), 'kept');
    assert.strictEqual(one(field, 7), 7, 'a value one member keeps is never converted by another');
    assert.strictEqual(one(field, true), 'refused: Invalid settings {v}: must be one of the types [string, number]');
    assert.strictEqual(one(field, null), 'refused: Invalid settings {v}: must be one of the types [string, number]');
    assert.strictEqual(one({ type: ['boolean', 'object'] }, 'true'), true);
    assert.strictEqual(one({ type: ['string', 'object'] }, null), null);
  });

  test('an-absent-field-resolves-to-its-coerced-default-and-is-never-judged', async () => {
    assert.strictEqual(one({ type: 'string', default: null }), '');
    assert.strictEqual(one({ type: 'number', default: 7 }), 7);
    assert.strictEqual(one({ type: 'number' }), 0);
    assert.strictEqual(one({ type: 'boolean', default: 'yes' }), true, 'a default a caller could not send still coerces');
    assert.strictEqual(one({ type: 'object', default: null }), null);
    assert.strictEqual(one({ type: ['string', 'number'] }), undefined);
    assert.strictEqual(one({ type: 'string', default: () => 'computed' }), 'computed', 'a function default runs');
  });

  test('bounds-clamp-numbers-and-truncate-strings-and-arrays', async () => {
    assert.strictEqual(one({ type: 'number', default: 50, min: 10, max: 100 }, 5), 10);
    assert.strictEqual(one({ type: 'number', default: 50, min: 10, max: 100 }, 200), 100);
    assert.strictEqual(one({ type: 'number', default: 5 }, -10), -10, 'no declared min, no floor');
    assert.strictEqual(one({ type: 'number', default: 5, max: 0 }, 3), 0, 'a declared 0 is a real bound');
    assert.strictEqual(one({ type: 'string', default: '', max: 3 }, 'abcdef'), 'abc');
    assert.deepStrictEqual(one({ type: 'array', default: [], max: 2 }, [1, 2, 3]), [1, 2]);
  });

  test('min-refuses-short-strings-and-arrays-sent-or-defaulted', async () => {
    assert.strictEqual(one({ type: 'string', default: '', min: 1 }), 'refused: Invalid settings {v}: must be at least 1 character');
    assert.strictEqual(one({ type: 'string', default: '', min: 2 }, 'a'), 'refused: Invalid settings {v}: must be at least 2 characters');
    assert.strictEqual(one({ type: 'array', default: [], min: 2 }, ['solo']), 'refused: Invalid settings {v}: must have at least 2 items');
    assert.strictEqual(one({ type: 'string', default: '', min: 1 }, 'ok'), 'ok');
  });

  test('enum-and-pattern-judge-only-sent-values', async () => {
    const mode = { type: 'string', enum: ['quick', 'full'], default: 'quick' };

    assert.strictEqual(one(mode, 'full'), 'full');
    assert.strictEqual(one(mode), 'quick');
    assert.strictEqual(one(mode, 'banana'), 'refused: Invalid settings {v}: must be one of [quick, full]');
    assert.strictEqual(one({ type: 'string', enum: ['a'], default: null }), '', 'an absent field is never judged');

    const zip = { type: 'string', pattern: /^\d{5}$/g };
    assert.strictEqual(one(zip, '12345'), '12345');
    assert.strictEqual(one(zip, '12345'), '12345', 'a global flag keeps no state between requests');
    assert.strictEqual(one(zip, 'abc'), 'refused: Invalid settings {v}: must match /^\\d{5}$/g');
  });

  test('required-reads-the-raw-input-and-never-pairs-with-default', async () => {
    const field = { type: 'string', required: true };

    assert.strictEqual(one(field), 'refused: Required key {v} is missing in settings');
    assert.strictEqual(one(field, ''), 'refused: Required key {v} is missing in settings', "'' counts as missing");
    assert.strictEqual(one(field, null), 'refused: Invalid settings {v}: must be a string', 'null is present, then judged by its type');
    assert.strictEqual(one({ type: 'boolean', required: true }, false), false);

    // The footgun: a required field's default could never apply, so it throws by name
    const footgun = thrownBy(() => validate({ action: { type: 'string', required: true, default: 'x' } }, {}));
    assert.match(footgun.message, /Invalid schema at "action": `required` never pairs with `default`/);

    const computed = thrownBy(() => validate({ a: { type: 'string', required: () => true } }, {}));
    assert.match(computed.message, /`required` is a boolean/);
  });

  test('a-forced-value-wins-over-input-and-default', async () => {
    assert.strictEqual(one({ type: 'number', value: 0 }, 99), 0);
    assert.strictEqual(one({ type: 'string', default: 'd', value: 'forced' }), 'forced');
    assert.strictEqual(one({ type: 'number', max: 10, value: 42 }, 999), 42, 'value applies after bounds');
  });

  test('a-forced-value-ignores-a-sent-value-of-the-wrong-type', async () => {
    assert.strictEqual(one({ type: 'number', value: 0 }, 'x'), 0, 'the route throws the sent value away, so its type is never judged');
    assert.strictEqual(one({ type: 'boolean', value: true }, { a: 1 }), true);
  });

  test('the-user-list-page-size-clamps-into-1-to-100', async () => {
    const declaration = Settings.declarationOf({ dir: FRAMEWORK_SCHEMAS_DIR, schema: 'admin/users', request: { method: 'GET' } });

    assert.strictEqual(validate(declaration, { limit: 500 }).data.limit, 100);
    assert.strictEqual(validate(declaration, { limit: 0 }).data.limit, 1);
    assert.strictEqual(validate(declaration, { limit: '50' }).data.limit, 50, 'a query string carries it as text');
    assert.strictEqual(validate(declaration, {}).data.limit, 20);
  });

  test('nested-fields-and-array-items-carry-their-own-limits', async () => {
    const declaration = {
      address: { type: 'object', default: {}, fields: {
        city: { type: 'string', default: '', max: 3 },
        zip: { type: 'string', required: true },
      } },
      tags: { type: 'array', of: { type: 'string', max: 2 }, default: [], max: 2 },
      rows: { type: 'array', default: [], of: { type: 'object', fields: { n: { type: 'number', min: 1 } } } },
    };

    assert.deepStrictEqual(validate(declaration, {
      address: { city: 'Springfield', zip: 90210, evil: 1 },
      tags: ['abc', 7, 'z'],
      rows: [{ n: -3, evil: 1 }],
    }).data, {
      address: { city: 'Spr', zip: '90210' },
      tags: ['ab', '7'],
      rows: [{ n: 1 }],
    });

    assert.strictEqual(validate(declaration, {}).error, 'Required key {address.zip} is missing in settings');
    assert.strictEqual(validate(declaration, { address: { zip: '1' }, rows: [{ n: 1 }, 'garbage'] }).error, 'Invalid settings {rows.1}: must be an object');
    assert.deepStrictEqual(validate({ tags: { type: 'array', of: { type: 'string' } } }, { tags: ['ok', 7] }).data, { tags: ['ok', '7'] });
    assert.strictEqual(validate({ tags: { type: 'array', of: { type: 'string' } } }, { tags: ['ok', true] }).error, 'Invalid settings {tags.1}: must be a string');
    assert.strictEqual(validate({ tags: { type: 'array', of: { type: 'string', min: 2 } } }, { tags: ['ok', 'x'] }).error, 'Invalid settings {tags.1}: must be at least 2 characters');
  });

  // Firestore cannot store an empty key, so a value no declaration strips is refused before any write
  test('a-value-passed-through-whole-is-refused-naming-where-it-holds-an-empty-key', async () => {
    const declaration = { data: { type: 'object' }, whitelist: { type: 'array' }, anyType: { type: 'any' } };
    const refusal = (input) => validate(declaration, input).error;

    assert.strictEqual(refusal({ data: { content: { '': 'x' } } }), 'Invalid settings {data.content}: holds an empty key');
    assert.strictEqual(refusal({ data: { '': 1 } }), 'Invalid settings {data}: holds an empty key');
    assert.strictEqual(refusal({ whitelist: [{ '': 1 }] }), 'Invalid settings {whitelist.0}: holds an empty key');
    assert.strictEqual(refusal({ anyType: { a: { '': 1 } } }), 'Invalid settings {anyType.a}: holds an empty key');
    assert.strictEqual(one({ type: ['string', 'object'] }, { '': 1 }), 'refused: Invalid settings {v}: holds an empty key', 'a type list passing an object through');
  });

  test('an-empty-key-a-declared-object-strips-an-authors-default-or-a-near-empty-key-passes', async () => {
    assert.deepStrictEqual(one({ type: 'object', fields: { a: { type: 'string' } } }, { a: 'x', '': 1 }), { a: 'x' }, 'a declared object strips it');
    assert.deepStrictEqual(one({ type: 'object', default: { '': 1 } }), { '': 1 }, 'a default is the author\'s and is never judged');
    assert.deepStrictEqual(one({ type: 'object' }, { ' ': 1, 'a.b': 2 }), { ' ': 1, 'a.b': 2 }, 'only the empty string is refused');
  });

  test('path-ids-come-from-the-request-path-alone', async () => {
    assert.deepStrictEqual(pathParams('/items/abc', 'items'), ['abc']);
    assert.deepStrictEqual(pathParams('/omega/items/abc/7', 'items'), ['abc', '7']);
    assert.deepStrictEqual(pathParams('/abc', 'items'), ['abc'], 'a function called at its own root: every segment is an id');
    assert.deepStrictEqual(pathParams('/omega/test/schema', 'test/schema'), []);

    const declaration = { id: { type: 'string', path: true, required: true }, page: { type: 'string', path: true } };

    assert.deepStrictEqual(validate(declaration, { id: 'sent-in-body' }, { pathParams: ['abc', '2'] }).data, { id: 'abc', page: '2' });
    assert.strictEqual(validate(declaration, { id: 'sent-in-body' }).error, 'Required key {id} is missing in settings', 'the caller cannot set a path id');

    const nested = thrownBy(() => validate({ o: { type: 'object', fields: { id: { type: 'string', path: true } } } }, {}));
    assert.match(nested.message, /Invalid schema at "o\.id": `path` is `true` on a top-level field/);
  });

  // ─── sentFields: the fields an edit request actually sent ───
  test('sent-fields-keep-only-what-the-raw-input-carried', async () => {
    const declaration = { title: { type: 'string' }, targeting: { type: 'object' } };
    const sent = (raw) => sentFields(validate(declaration, raw).data, raw);

    assert.strictEqual(validate(declaration, {}).data.title, '', 'the adapter fills the absent title');
    assert.deepStrictEqual(sent({}), {}, 'a field the caller left out is not sent');
    assert.deepStrictEqual(sent({ title: '' }), { title: '' }, 'a field sent empty counts as sent');
    assert.deepStrictEqual(sent({ title: undefined, targeting: { a: 1 } }), { targeting: { a: 1 } }, 'a key carried as undefined is not sent');
    assert.deepStrictEqual(sent({ title: 'x', stray: 1 }), { title: 'x' }, 'a key the schema stripped stays stripped');
  });

  test('sent-fields-throw-on-a-raw-input-that-is-not-a-plain-object', async () => {
    assert.throws(() => sentFields({ title: 'x' }, undefined), { message: /plain object/ });
    assert.throws(() => sentFields({ title: 'x' }, ['title']), { message: /plain object/ });
  });

  test('a-malformed-declaration-throws-naming-the-field', async () => {
    assert.match(thrownBy(() => validate({ a: { type: 'string', defualt: 'x' } }, {})).message, /"a": unknown key\(s\) defualt/);
    assert.match(thrownBy(() => validate({ a: { type: 'text' } }, {})).message, /"a": `type` must be one of/);
    assert.match(thrownBy(() => validate({ a: { default: 1 } }, {})).message, /"a": `type` must be one of/);
    assert.match(thrownBy(() => validate({ a: { type: 'string', of: { type: 'string' } } }, {})).message, /`of` belongs to `type: 'array'`/);
    assert.match(thrownBy(() => validate({ a: { type: 'array', fields: {} } }, {})).message, /`fields` belongs to `type: 'object'`/);
    assert.match(thrownBy(() => validate({ a: 'string' }, {})).message, /"a": a field is a plain object/);
    assert.match(thrownBy(() => validate({ a: { type: 'string', description: 5 } }, {})).message, /Invalid schema at "a": `description` is a string/);
  });

  test('a-description-changes-nothing-validation-resolves', async () => {
    const field = { type: 'string', default: 'd', max: 3 };

    assert.deepStrictEqual(validate({ v: { ...field, description: 'x' } }, { v: 'abcdef' }), validate({ v: field }, { v: 'abcdef' }));
  });

  // ─── toJsonSchema: a declaration as JSON Schema (an MCP tool's inputs) ───
  test('to-json-schema-carries-each-field-key-under-its-json-schema-name', async () => {
    assert.deepStrictEqual(toJsonSchema({
      name: { type: 'string', required: true, description: 'N' },
      limit: { type: 'number', default: 10, min: 1, max: 100 },
    }), {
      type: 'object',
      properties: { name: { type: 'string', description: 'N' }, limit: { type: 'number', default: 10 } },
      required: ['name'],
    });

    const { properties } = toJsonSchema({
      list: { type: ['string', 'number'] },
      either: { type: ['string', 'object'] },
      anything: { type: 'any' },
      tags: { type: 'array', of: { type: 'string' } },
      address: { type: 'object', fields: { zip: { type: 'string', required: true } } },
      code: { type: 'string', pattern: /^\d+$/, min: 2, max: 8, enum: ['12', '345'] },
      items: { type: 'array', min: 1, max: 5 },
    });

    assert.deepStrictEqual(properties.list, { type: ['string', 'number'] }, 'a type list stays a list, with no null its members refuse');
    assert.deepStrictEqual(properties.either, { type: ['string', 'object', 'null'] }, 'a list holding object keeps a sent null');
    assert.deepStrictEqual(properties.anything, {}, 'any gives no type');
    assert.deepStrictEqual(properties.tags, { type: 'array', items: { type: 'string' } });
    assert.deepStrictEqual(properties.address, { type: 'object', properties: { zip: { type: 'string' } }, required: ['zip'] });
    assert.deepStrictEqual(properties.code, { type: 'string', pattern: '^\\d+$', minLength: 2, enum: ['12', '345'] }, 'max cuts, so only min is a bound');
    assert.deepStrictEqual(properties.items, { type: 'array', minItems: 1 });
  });

  test('to-json-schema-leaves-out-what-a-caller-cannot-set', async () => {
    const schema = toJsonSchema({
      id: { type: 'string', path: true },
      total: { type: 'number', value: 0 },
      stamp: { type: 'number', default: () => 1 },
      name: { type: 'string', clean: /[<>]/g, trim: false, sanitize: false },
    });

    assert.deepStrictEqual(schema, { type: 'object', properties: { stamp: { type: 'number' }, name: { type: 'string' } } });
  });

  test('to-json-schema-offers-null-on-the-campaign-routes-exactly-where-a-sent-null-is-kept', async () => {
    const put = toJsonSchema(Settings.declarationOf({ dir: FRAMEWORK_SCHEMAS_DIR, schema: 'marketing/campaigns', request: { method: 'PUT' } }));
    const post = toJsonSchema(Settings.declarationOf({ dir: FRAMEWORK_SCHEMAS_DIR, schema: 'marketing/campaigns', request: { method: 'POST' } }));

    for (const key of ['data', 'filters', 'utm', 'recurrence']) {
      assert.deepStrictEqual(put.properties[key].type, ['object', 'null'], `${key}: a null clears it`);
    }

    assert.deepStrictEqual(put.properties.sendAt.type, ['string', 'number'], 'a send time cannot be cleared');
    assert.deepStrictEqual([put.properties.preheader.type, put.properties.lists.type, put.properties.all.type], ['string', 'array', 'boolean']);
    assert.deepStrictEqual(post.required, ['name', 'subject']);
    assert.deepStrictEqual(post.required.map((key) => post.properties[key].type), ['string', 'string'], 'a required field admits no null');
  });

  test('to-json-schema-carries-the-campaign-segment-lists-as-lists-of-strings', async () => {
    const put = toJsonSchema(Settings.declarationOf({ dir: FRAMEWORK_SCHEMAS_DIR, schema: 'marketing/campaigns', request: { method: 'PUT' } }));
    const post = toJsonSchema(Settings.declarationOf({ dir: FRAMEWORK_SCHEMAS_DIR, schema: 'marketing/campaigns', request: { method: 'POST' } }));

    for (const [method, schema] of [['POST', post], ['PUT', put]]) {
      assert.deepStrictEqual(schema.properties.segments.items, { type: 'string' }, `${method} segments`);
      assert.deepStrictEqual(schema.properties.excludeSegments.items, { type: 'string' }, `${method} excludeSegments`);
    }
  });

  test('to-json-schema-throws-on-a-malformed-declaration-as-validation-does', async () => {
    assert.match(thrownBy(() => toJsonSchema({ a: { type: 'text' } })).message, /Invalid schema at "a": `type` must be one of/);
    assert.match(thrownBy(() => toJsonSchema({ a: { type: 'string', description: 5 } })).message, /Invalid schema at "a": `description` is a string/);
  });

  // JSON Schema has no regex flags: dropping them would offer a stricter rule than the route enforces
  test('to-json-schema-throws-on-a-pattern-with-flags-naming-the-field', async () => {
    const nested = thrownBy(() => toJsonSchema({ address: { type: 'object', fields: { code: { type: 'string', pattern: /^[a-z]+$/i } } } }));
    const item = thrownBy(() => toJsonSchema({ tags: { type: 'array', of: { type: 'string', pattern: /^x/u } } }));

    assert.match(nested.message, /Invalid schema at "address\.code": `pattern` \/\^\[a-z\]\+\$\/i carries flags \(i\)/);
    assert.match(item.message, /Invalid schema at "tags\[\]": `pattern` \/\^x\/u carries flags \(u\)/);
    assert.deepStrictEqual(validate({ v: { type: 'string', pattern: /^a/i } }, { v: 'A' }), { data: { v: 'A' } }, 'validation keeps the flags it enforces');
  });

  // ─── The pipeline: the validated input over the raw one ───
  test('include-unknown-hands-the-route-the-cut-list-and-the-undeclared-key', async () => {
    const schemasDir = schemaDir({ 'items/post.js': 'export default () => ({ tags: { type: \'array\', max: 2 } });' });
    const routesDir = schemaDir({ 'items/post.js': 'export default async ({ ctx, data }) => ctx.respond(data);' });
    const serve = (req, res) => omega.routes.run('items', { req, res }, { routesDir, schemasDir, includeUnknown: true });

    const answer = await serveOnce(serve, { path: '/items', method: 'POST', body: { tags: ['a', 'b', 'c'], extra: { note: 'kept' } } });

    assert.deepStrictEqual(JSON.parse(answer.text), { tags: ['a', 'b'], extra: { note: 'kept' } });
  });

  test('a-multipart-request-reaches-the-route-as-its-fields-the-query-over-them', async () => {
    const routesDir = schemaDir({ 'items/post.js': 'export default async ({ ctx, data }) => ctx.respond({ data, body: ctx.request.body, files: Object.keys(ctx.request.multipart.files) });' });
    const serve = (req, res) => omega.routes.run('items', { req, res }, { routesDir, validate: false });

    const body = new FormData();
    body.set('name', 'Ada');
    body.set('folder', 'field');
    body.set('photo', new Blob([Buffer.alloc(2048, 7)]), 'photo.bin');
    const answer = JSON.parse((await serveOnce(serve, { path: '/items?folder=query', method: 'POST', body })).text);

    assert.deepStrictEqual(answer, { data: { name: 'Ada', folder: 'query' }, body: { name: 'Ada', folder: 'field' }, files: ['photo'] });
  });

  for (const sanitize of [false, true]) {
    test(`a-nested-proto-key-reaches-the-route-as-an-ordinary-key-sanitize-${sanitize}`, async () => {
      const schemasDir = schemaDir({ 'items/post.js': 'export default () => ({ filter: { type: \'object\' }, raw: { type: \'object\', sanitize: false } });' });
      // What the route reads off each object the caller nested: `admin` is the sent prototype's own field
      const routesDir = schemaDir({ 'items/post.js': `const seen = (object) => ({ ordinary: Object.getPrototypeOf(object) === Object.prototype, admin: object.admin, keys: Object.keys(object), name: object.name });
export default async ({ ctx, data }) => ctx.respond({ inner: seen(data.filter.inner), row: seen(data.filter.rows[0]), raw: seen(data.raw.inner) });` });
      const serve = (req, res) => omega.routes.run('items', { req, res }, { routesDir, schemasDir, sanitize });

      // Parsed and stringified again, the key goes out in the request's JSON text as typed here
      const sent = '{ "__proto__": { "admin": "yes" }, "name": " Ada " }';
      const body = JSON.parse(`{ "filter": { "inner": ${sent}, "rows": [${sent}] }, "raw": { "inner": ${sent} } }`);
      const answer = JSON.parse((await serveOnce(serve, { path: '/items', method: 'POST', body })).text);

      const ordinary = { ordinary: true, keys: ['__proto__', 'name'], name: 'Ada' };
      assert.deepStrictEqual(answer, { inner: ordinary, row: ordinary, raw: ordinary });
    });
  }

  test('a-date-a-schema-defaults-to-reaches-the-route-as-a-date-sanitized-or-not', async () => {
    const schemasDir = schemaDir({ 'items/post.js': 'export default () => ({ since: { type: \'any\', default: () => new Date(0) } });' });
    const routesDir = schemaDir({ 'items/post.js': 'export default async ({ ctx, data }) => ctx.respond(data);' });

    for (const sanitize of [false, true]) {
      const serve = (req, res) => omega.routes.run('items', { req, res }, { routesDir, schemasDir, sanitize });
      const answer = await serveOnce(serve, { path: '/items', method: 'POST', body: {} });

      assert.deepStrictEqual(JSON.parse(answer.text), { since: '1970-01-01T00:00:00.000Z' }, `sanitize: ${sanitize}`);
    }
  });

  test('a-field-that-says-trim-false-reaches-the-route-as-it-was-sent-and-every-other-trimmed', async () => {
    const schemasDir = schemaDir({ 'items/post.js': `export default () => ({
      text: { type: 'string', trim: false },
      document: { type: 'object', trim: false },
      page: { type: 'object', fields: { source: { type: 'string', trim: false }, title: { type: 'string' } } },
      name: { type: 'string' },
      tags: { type: 'array' },
    });` });
    const routesDir = schemaDir({ 'items/post.js': 'export default async ({ ctx, data }) => ctx.respond(data);' });
    const serve = (req, res) => omega.routes.run('items', { req, res }, { routesDir, schemasDir });
    const kept = { text: '# Hello\n', document: { lines: [' a ', { note: 'b\n' }] } };

    const answer = await serveOnce(serve, { path: '/items', method: 'POST', body: { ...kept, page: { source: '  x\n', title: ' Home ' }, name: ' Ada ', tags: [' a '] } });

    assert.strictEqual(answer.status, 200, answer.text);
    assert.deepStrictEqual(JSON.parse(answer.text), { ...kept, page: { source: '  x\n', title: 'Home' }, name: 'Ada', tags: ['a'] });
  });

  // ─── The service: schema file resolution ───
  test('a-declaration-read-with-no-request-loads-as-resolve-does', async () => {
    const dir = schemaDir({
      'thing/index.js': `export default ({ user, method, body, query, headers, geolocation }) => ({
        owner: { type: 'string', default: String(user.auth.uid), description: [method, Object.keys({ ...body, ...query, ...headers, ...geolocation }).length].join(':') },
      });`,
    });
    const declaration = Settings.declarationOf({ dir, schema: 'thing', request: { method: 'PUT' } });

    assert.deepStrictEqual(declaration, { owner: { type: 'string', default: 'null', description: 'PUT:0' } }, 'the index fallback, called with a signed-out user and empty request parts');
    assert.strictEqual(thrownBy(() => Settings.declarationOf({ dir, schema: 'other', request: { method: 'GET' } })).code, 500, 'no schema file is the same 500');
  });

  test('the-method-file-wins-over-index-and-index-is-the-fallback', async () => {
    const dir = schemaDir({
      'thing/post.js': NAME_SCHEMA.replace('%LABEL%', 'from-post'),
      'thing/index.js': NAME_SCHEMA.replace('%LABEL%', 'from-index'),
    });

    assert.strictEqual(new Settings(makeCtx({ method: 'POST' })).resolve({ dir, schema: 'thing' }).name, 'from-post');
    assert.strictEqual(new Settings(makeCtx({ method: 'DELETE' })).resolve({ dir, schema: 'thing' }).name, 'from-index');
    assert.strictEqual(new Settings(makeCtx({ method: 'GET' })).resolve({ dir, schema: 'thing.js' }).name, 'from-index', 'a .js suffix is tolerated');
  });

  test('neither-file-present-is-an-honest-500-naming-both-paths', async () => {
    const dir = schemaDir({ 'other/index.js': NAME_SCHEMA.replace('%LABEL%', 'x') });
    const thrown = thrownBy(() => new Settings(makeCtx({ method: 'PATCH' })).resolve({ dir, schema: 'thing' }));

    assert.strictEqual(thrown.code, 500);
    assert.match(thrown.message, /No schema for PATCH request: expected thing\/patch\.js or thing\/index\.js/);
  });

  // The masking guard: a schema file that EXISTS but throws, or whose own
  // import fails (ERR_MODULE_NOT_FOUND too, its message naming the schema
  // file), surfaces its own error, never the index fallback
  test('a-broken-schema-file-surfaces-its-own-error', async () => {
    const index = NAME_SCHEMA.replace('%LABEL%', 'from-index');
    const throwing = schemaDir({ 'thing/post.js': 'throw new Error("the schema itself is broken");\nexport default () => ({});', 'thing/index.js': index });
    const innerRequire = schemaDir({ 'thing/post.js': 'import "a-package-that-does-not-exist";\nexport default () => ({});', 'thing/index.js': index });
    const brokenIndex = schemaDir({ 'thing/index.js': 'import "another-package-that-does-not-exist";\nexport default () => ({});' });

    assert.strictEqual(thrownBy(() => new Settings(makeCtx()).resolve({ dir: throwing, schema: 'thing' })).message, 'the schema itself is broken');

    const inner = thrownBy(() => new Settings(makeCtx()).resolve({ dir: innerRequire, schema: 'thing' }));
    assert.strictEqual(inner.code, 'ERR_MODULE_NOT_FOUND');
    assert.match(inner.message, /a-package-that-does-not-exist/);

    const broken = thrownBy(() => new Settings(makeCtx()).resolve({ dir: brokenIndex, schema: 'thing' }));
    assert.match(broken.message, /another-package-that-does-not-exist/);
  });

  test('a-schema-that-returns-no-declaration-is-a-500-and-a-refusal-a-400', async () => {
    const dir = schemaDir({
      'none/post.js': 'export default () => null;',
      'strict/post.js': 'export default () => ({ email: { type: \'string\', required: true } });',
    });

    const none = thrownBy(() => new Settings(makeCtx()).resolve({ dir, schema: 'none' }));
    assert.strictEqual(none.code, 500);
    assert.strictEqual(none.message, 'Invalid schema none: the schema function must return a plain field declaration');

    const refused = thrownBy(() => new Settings(makeCtx()).resolve({ dir, schema: 'strict' }));
    assert.strictEqual(refused.code, 400);
    assert.strictEqual(refused.message, 'Required key {email} is missing in settings');
  });

  // ─── The service: the context and the splits ───
  test('the-schema-receives-the-raw-parts-by-name-and-the-declaration-is-kept', async () => {
    const dir = schemaDir({
      'echo/post.js': `export default (context) => {
            global.__omegaSchemaContext = context;
            return { html: { type: 'string', default: '', sanitize: false }, title: { type: 'string', default: '' } };
          };`,
    });
    const request = { body: { a: 1 }, query: { q: '2' }, path: '/echo', headers: { h: 'x', 'cf-ipcountry': 'US' } };
    const ctx = makeCtx(request);
    const settings = new Settings(ctx);
    // What the schema was handed by one resolve
    const handed = (options) => {
      settings.resolve({ dir, schema: 'echo', ...options });
      const context = global.__omegaSchemaContext;
      delete global.__omegaSchemaContext;

      return context;
    };
    const context = handed();

    assert.deepStrictEqual(Object.keys(context).sort(), ['body', 'geolocation', 'headers', 'method', 'path', 'query', 'user']);
    assert.strictEqual(context.user, ctx.user, 'the caller, the User instance itself');
    assert.strictEqual(handed({ user: premiumUser }).user.plan, 'pro', 'or the one it is told, getters, never raw');
    assert.deepStrictEqual([context.body, context.query, context.path, context.method, context.headers], [request.body, request.query, '/echo', 'POST', request.headers]);
    assert.strictEqual(context.geolocation.country, 'US', 'the geolocation read off the request');
    assert.strictEqual(settings.declaration.html.sanitize, false, 'the sanitize pass reads the declaration');
  });

  test('split-on-plan', async () => {
    const input = { requiredField: 'x', planBasedLimit: 500, premiumOnlyField: 'mine' };

    const basic = validate(referenceSchema({ user: basicUser }), input).data;
    assert.strictEqual(basic.planBasedLimit, 100);
    assert.strictEqual('premiumOnlyField' in basic, false);

    const premium = validate(referenceSchema({ user: premiumUser }), { ...input, conditionalRequired: 'yes' }).data;
    assert.strictEqual(premium.planBasedLimit, 500, 'premium max 1000');
    assert.strictEqual(premium.premiumOnlyField, 'mine');
    assert.strictEqual(validate(referenceSchema({ user: premiumUser }), input).error, 'Required key {conditionalRequired} is missing in settings');
  });

  test('split-on-query-path-method-and-header', async () => {
    const dir = schemaDir({
      'items/index.js': `export default ({ query, path, method, headers }) => {
            const fields = {
              id: { type: 'string', path: true },
              tags: { type: 'array', default: [], max: 2 },
              total: { type: 'number', value: 0 },
              note: { type: 'string', default: '' },
              mode: { type: 'string', default: 'quick' },
            };
            if (query.bulk === 'true') fields.tags.max = 50;
            if (path.endsWith('/admin')) fields.total = { type: 'number', default: 0 };
            if (method === 'PUT') fields.note = { type: 'string', required: true };
            if (headers['x-mode'] === 'full') fields.mode.enum = ['full'];
            return fields;
          };`,
    });
    const run = (request) => {
      const ctx = makeCtx({ path: '/items/abc', ...request });
      try {
        return new Settings(ctx).resolve({ dir, schema: 'items' });
      } catch (e) {
        return e.message;
      }
    };
    const tags = ['a', 'b', 'c'];

    assert.deepStrictEqual(run({ body: { tags, total: 9 } }), { id: 'abc', tags: ['a', 'b'], total: 0, note: '', mode: 'quick' });
    assert.deepStrictEqual(run({ body: { tags }, query: { bulk: 'true' } }).tags, tags, 'query split');
    assert.strictEqual(run({ path: '/items/admin', body: { total: 9 } }).total, 9, 'path split');
    assert.strictEqual(run({ method: 'PUT', body: {} }), 'Required key {note} is missing in settings', 'method split');
    assert.strictEqual(run({ headers: { 'x-mode': 'full' }, body: { mode: 'quick' } }), 'Invalid settings {mode}: must be one of [full]', 'header split');
  });
});
