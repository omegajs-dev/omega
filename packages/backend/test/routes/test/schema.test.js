/**
 * Test: POST /test/schema
 * Comprehensive schema validation tests
 * Tests all field types, options, and plan-based variations
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');

describe('Schema validation', () => {
  // ===================
  // BASIC TYPES
  // ===================
  test('default-values-applied', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided', // Must provide required field
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // Check all defaults are applied
    assert.strictEqual(settings.stringField, 'default-string', 'String default');
    assert.strictEqual(settings.numberField, 42, 'Number default');
    assert.strictEqual(settings.booleanField, false, 'Boolean default');
    assert.deepStrictEqual(settings.arrayField, ['a', 'b', 'c'], 'Array default');
    // Note: Object defaults may include schema metadata due to powertools.defaults() behavior
    assert.strictEqual(settings.objectField.key, 'value', 'Object default key');
  });

  test('user-values-override-defaults', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      stringField: 'custom-string',
      numberField: 100,
      booleanField: true,
      arrayField: ['x', 'y'],
      objectField: { custom: 'data' },
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.stringField, 'custom-string', 'String overridden');
    assert.strictEqual(settings.numberField, 100, 'Number overridden');
    assert.strictEqual(settings.booleanField, true, 'Boolean overridden');
    assert.deepStrictEqual(settings.arrayField, ['x', 'y'], 'Array overridden');
    assert.strictEqual(settings.objectField.custom, 'data', 'Object overridden');
  });

  // ===================
  // REQUIRED FIELDS
  // ===================
  test('required-field-missing-fails', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      // NOT providing requiredField
    });

    assertError(response, 400, 'Should fail with 400 for missing required field');
  });

  test('required-field-provided-succeeds', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'i-am-required',
    });

    assertSuccess(response, 'Should succeed when required field provided');
    assert.strictEqual(response.data.settings.requiredField, 'i-am-required', 'Required field value');
  });

  test('conditional-required-basic-user', async () => {
    const http = (await emulator()).http.as('basic');
    // Basic user - conditionalRequired should NOT be required
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
      // NOT providing conditionalRequired
    });

    assertSuccess(response, 'Basic user should succeed without conditionalRequired');
  });

  test('conditional-required-premium-user', async () => {
    const http = (await emulator()).http.as('premium-active');
    // Premium user - conditionalRequired SHOULD be required
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
      // NOT providing conditionalRequired
    });

    assertError(response, 400, 'Premium user should fail without conditionalRequired');
  });

  test('conditional-required-premium-provided', async () => {
    const http = (await emulator()).http.as('premium-active');
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
      conditionalRequired: 'also-provided',
    });

    assertSuccess(response, 'Premium user should succeed with conditionalRequired');
  });

  // ===================
  // FUNCTION DEFAULTS
  // ===================
  test('function-default-executed', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // functionDefault should be a generated string
    assert.match(settings.functionDefault, /^generated-\d+$/, 'Function default should be generated');
  });

  test('user-based-default-authenticated', async () => {
    const { http, accounts } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // userBasedDefault should be the user's UID
    assert.strictEqual(settings.userBasedDefault, accounts.basic.uid, 'User-based default should be UID');
  });

  test('user-based-default-unauthenticated', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // userBasedDefault should be 'anonymous' for unauthenticated users
    assert.strictEqual(settings.userBasedDefault, 'anonymous', 'User-based default should be anonymous');
  });

  // ===================
  // FORCED VALUE
  // ===================
  test('forced-value-overrides-user-input', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      forcedValue: 'user-tried-to-set-this',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // forcedValue should always be the schema's value, not user input
    assert.strictEqual(settings.forcedValue, 'always-this-value', 'Forced value should override user input');
  });

  // ===================
  // MIN/MAX FOR NUMBERS
  // ===================
  test('min-number-enforced', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      minNumber: -5, // Below min of 1
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // Should be clamped to min
    assert.strictEqual(settings.minNumber, 1, 'Number should be clamped to min');
  });

  test('max-number-enforced', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      maxNumber: 500, // Above max of 100
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // Should be clamped to max
    assert.strictEqual(settings.maxNumber, 100, 'Number should be clamped to max');
  });

  test('clamped-number-within-range', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      clampedNumber: 75, // Within range 10-100
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.clampedNumber, 75, 'Number within range should be unchanged');
  });

  test('clamped-number-below-range', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      clampedNumber: 5, // Below min of 10
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.clampedNumber, 10, 'Number should be clamped to min');
  });

  test('clamped-number-above-range', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      clampedNumber: 200, // Above max of 100
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.clampedNumber, 100, 'Number should be clamped to max');
  });

  // ===================
  // MIN/MAX FOR STRINGS
  // ===================
  test('max-length-string-truncated', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      maxLengthString: 'this-is-way-too-long-for-the-limit', // max is 10
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.maxLengthString.length, 10, 'String should be truncated to max length');
    assert.strictEqual(settings.maxLengthString, 'this-is-wa', 'String should be truncated correctly');
  });

  // ===================
  // MIN/MAX FOR ARRAYS
  // ===================
  test('max-length-array-truncated', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      maxLengthArray: ['a', 'b', 'c', 'd', 'e'], // max is 3
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.maxLengthArray.length, 3, 'Array should be truncated to max length');
    assert.deepStrictEqual(settings.maxLengthArray, ['a', 'b', 'c'], 'Array should be truncated correctly');
  });

  // ===================
  // PLAN-BASED LIMITS
  // ===================
  test('plan-based-limit-basic-user', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
      planBasedLimit: 500, // Basic max is 100
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.planBasedLimit, 100, 'Basic user should be clamped to 100');
  });

  test('plan-based-limit-premium-user', async () => {
    const http = (await emulator()).http.as('premium-active');
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
      conditionalRequired: 'provided', // Required for premium
      planBasedLimit: 500, // Premium max is 1000
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.planBasedLimit, 500, 'Premium user should allow 500');
  });

  // ===================
  // MULTIPLE TYPES
  // ===================
  test('multi-type-accepts-string', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      multiType: 'hello',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.multiType, 'hello', 'Should accept string');
    assert.strictEqual(typeof settings.multiType, 'string', 'Should be string type');
  });

  test('multi-type-accepts-number', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      multiType: 123,
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.multiType, 123, 'Should accept number');
    assert.strictEqual(typeof settings.multiType, 'number', 'Should be number type');
  });

  // ===================
  // ANY TYPE
  // ===================
  test('any-type-accepts-anything', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      anyType: { complex: { nested: ['data', 123, true] } },
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.deepStrictEqual(settings.anyType, { complex: { nested: ['data', 123, true] } }, 'Should accept any type');
  });

  // ===================
  // CLEAN (REGEX)
  // ===================
  test('clean-regex-removes-characters', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      cleanedString: 'hello@world!123#test',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.cleanedString, 'helloworld123test', 'Non-alphanumeric should be removed');
  });

  // ===================
  // CLEAN (FUNCTION)
  // ===================
  test('clean-function-transforms-value', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      cleanedFunction: '  HELLO WORLD  ',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.cleanedFunction, 'hello world', 'Should be lowercased and trimmed');
  });

  // ===================
  // NESTED OBJECTS
  // ===================
  test('nested-defaults-applied', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.notStrictEqual(settings.nested.level1, undefined, 'Nested property should exist');
    assert.strictEqual(settings.nested.level1, 'nested-default', 'Nested default should be applied');
  });

  test('nested-values-overridden', async () => {
    const { http } = await emulator();
    const response = await http.as('basic').post('omega/test/schema', {
      requiredField: 'provided',
      nested: {
        level1: 'custom-nested',
      },
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    assert.strictEqual(settings.nested.level1, 'custom-nested', 'Nested value should be overridden');
  });

  // ===================
  // UNAUTHENTICATED
  // ===================
  test('unauthenticated-request', async () => {
    const { http } = await emulator();
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
    });

    assertSuccess(response, 'Unauthenticated request should succeed');

    const { user } = response.data;

    assert.strictEqual(user.authenticated, false, 'Should be unauthenticated');
    assert.strictEqual(user.subscription, 'basic', 'Should default to basic subscription');
  });

  // ===================
  // AVAILABILITY
  // ===================
  test('premium-only-field-basic-user', async () => {
    const http = (await emulator()).http.as('basic');
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
      premiumOnlyField: 'trying-to-use-premium-feature',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // Basic user should NOT have access to premiumOnlyField
    assert.ok(!('premiumOnlyField' in settings), 'Basic user should not have premiumOnlyField');
  });

  test('premium-only-field-premium-user', async () => {
    const http = (await emulator()).http.as('premium-active');
    const response = await http.post('omega/test/schema', {
      requiredField: 'provided',
      conditionalRequired: 'provided',
      premiumOnlyField: 'using-premium-feature',
    });

    assertSuccess(response, 'Request should succeed');

    const { settings } = response.data;

    // Premium user SHOULD have access to premiumOnlyField
    assert.ok('premiumOnlyField' in settings, 'Premium user should have premiumOnlyField');
    assert.strictEqual(settings.premiumOnlyField, 'using-premium-feature', 'Premium user can set value');
  });
});
