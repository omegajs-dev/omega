// migrateTarget: the desktop leg of the brand root's `omega migrate`. Desktop
// carries no legacy move today, yet exposes the same entry as every framework,
// so the manager's walk never special-cases a framework name.

const path = require('path');
const fs = require('fs');
const os = require('os');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const { migrateTarget } = require(path.join(SRC, 'commands', 'lib', 'migrate.js'));
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/desktop/test');

describe('migrateTarget: the desktop leg answers the shared shape, empty', () => {
  test('report mode and execute both answer three empty lists', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-migrate-'));

    assert.deepStrictEqual(migrateTarget(tmp), { due: [], changed: [], errors: [] });
    assert.deepStrictEqual(migrateTarget(tmp, { execute: true }), { due: [], changed: [], errors: [] });
    assert.deepStrictEqual(fs.readdirSync(tmp), []);
  });
});
