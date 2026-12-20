/**
 * Test: POST /user/settings/validate reads the consumer's `defaults.js` (under
 * the instance's cwd) as an ES module whose default export is a function
 *
 * Each case sends one real request through the `omega_api` dispatch, signed in
 * as the basic persona, with the instance's cwd at a scratch folder holding
 * the defaults file.
 */
const path = require('node:path');
const { dispatch } = require('../../../dist/omega/router.js');
const { bootOmega } = require('../../lib/_boot-omega.js');
const { serveOnce } = require('../../lib/_handler-cases.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, writeTree } = require('@omega.js/backend/test');

// Two settings declarations: `app`, a field the user sets beside one left to its default, and `lists`, a list
const DECLARATION = `{
  app: { all: { theme: { type: 'string', default: 'dark' }, fontSize: { type: 'number', default: 14 } } },
  lists: { all: { tags: { type: 'array', default: [] } } },
}`;

// A user validating their own settings, signed in as that user, through dispatch()
const validate = (omega, account, settings) => serveOnce((req, res) => dispatch(omega, req, res), {
  path: '/omega/user/settings/validate',
  method: 'POST',
  headers: { Authorization: `Bearer ${account.privateKey}` },
  body: { uid: account.uid, defaultsPath: 'app', existingSettings: {}, newSettings: { theme: 'light' }, ...settings },
});

describe('User settings validate route: the consumer defaults.js is an ES module', () => {
  test('an-es-module-defaults-js-is-read-and-the-settings-validate-against-it', async () => {
    const { accounts } = await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({ 'defaults.js': `export default () => (${DECLARATION});\n` }, 'omega-backend-handlers-');

    const answer = await validate(omega, accounts.basic);

    assert.strictEqual(answer.status, 200, answer.text);
    assert.deepStrictEqual(JSON.parse(answer.text), { theme: 'light', fontSize: 14 }, 'the user value, and the declared default beside it');
  });

  test('the-new-settings-win-over-the-stored-ones-a-shorter-list-whole', async () => {
    const { accounts } = await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({ 'defaults.js': `export default () => (${DECLARATION});\n` }, 'omega-backend-handlers-');

    const list = await validate(omega, accounts.basic, {
      defaultsPath: 'lists', existingSettings: { tags: ['a', 'b', 'c'] }, newSettings: { tags: ['x'] },
    });
    const fields = await validate(omega, accounts.basic, { existingSettings: { theme: 'dark', fontSize: 16 } });

    assert.deepStrictEqual(JSON.parse(list.text), { tags: ['x'] }, 'the removed entries stay removed');
    assert.deepStrictEqual(JSON.parse(fields.text), { theme: 'light', fontSize: 16 }, 'a setting not sent keeps its stored value');
  });

  test('a-module-exports-defaults-js-answers-500-naming-the-file-and-the-es-module-form', async () => {
    const { accounts } = await emulator();
    const omega = bootOmega();
    omega.cwd = writeTree({ 'defaults.js': `module.exports = () => (${DECLARATION});\n` }, 'omega-backend-handlers-');

    const answer = await validate(omega, accounts.basic);

    assert.strictEqual(answer.status, 500, answer.text);
    assert.ok(answer.text.includes(`${path.join(omega.cwd, 'defaults.js')} must be an ES module with one default export (`));
  });
});
