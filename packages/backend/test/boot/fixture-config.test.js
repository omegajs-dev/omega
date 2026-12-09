/**
 * The bundled fixture project's config loads clean: every run of the fixture
 * loads it, so a schema finding there would print on every run and hide a real
 * one beside it.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { loadConfig } = require('../helpers/_shared-config.js');

const FIXTURE = path.join(__dirname, '..', '..', 'dist', 'test', 'fixtures', 'firebase-project');

describe('the bundled fixture config', () => {
  test('loads with no schema error and no warning', () => {
    const { errors, warnings } = loadConfig(FIXTURE, 'backend', { record: false });

    assert.deepStrictEqual(errors, [], 'the fixture config has no schema error');
    assert.deepStrictEqual(warnings, [], 'the fixture config has no schema warning');
  });
});
