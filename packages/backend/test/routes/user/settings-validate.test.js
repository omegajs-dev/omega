/**
 * Test: POST /user/settings/validate reads the consumer's `defaults.js` (under
 * the instance's cwd) as an ES module whose default export is a function
 *
 * Run: npx omega test backend:routes/user/settings-validate
 *
 * Each case sends one real request through the `omega_api` dispatch, signed in
 * as the basic persona, with the instance's cwd at a scratch folder holding
 * the defaults file.
 */
const path = require('node:path');
const { dispatch } = require('../../../dist/omega/router.js');
const { bootOmega } = require('../../helpers/_boot-omega.js');
const { scratch, serveOnce } = require('../../helpers/_handler-cases.js');
const { withScratchHome } = require('../../helpers/_scratch-home.js');
const defineCases = require('../../../dist/vendor/devkit/test/define-cases.js');

// One settings declaration under `app`: a field the user sets and one left to its default
const DECLARATION = "{ app: { all: { theme: { type: 'string', default: 'dark' }, fontSize: { type: 'number', default: 14 } } } }";

// A user validating their own settings, signed in as that user, through dispatch()
const validate = (omega, account) => serveOnce((req, res) => dispatch(omega, req, res), {
  path: '/omega/user/settings/validate',
  method: 'POST',
  headers: { Authorization: `Bearer ${account.privateKey}` },
  body: { uid: account.uid, defaultsPath: 'app', existingSettings: {}, newSettings: { theme: 'light' } },
});

module.exports = defineCases(withScratchHome({
  description: 'User settings validate route: the consumer defaults.js is an ES module',
  type: 'group',

  tests: [
    {
      name: 'an-es-module-defaults-js-is-read-and-the-settings-validate-against-it',
      async run({ expect, after, accounts }) {
        const omega = bootOmega();
        omega.cwd = scratch(after, { 'defaults.js': `export default () => (${DECLARATION});\n` });

        const answer = await validate(omega, accounts.basic);

        expect(answer.status, answer.text).toBe(200);
        expect(JSON.parse(answer.text), 'the user value, and the declared default beside it').toEqual({ theme: 'light', fontSize: 14 });
      },
    },

    {
      name: 'a-module-exports-defaults-js-answers-500-naming-the-file-and-the-es-module-form',
      async run({ expect, after, accounts }) {
        const omega = bootOmega();
        omega.cwd = scratch(after, { 'defaults.js': `module.exports = () => (${DECLARATION});\n` });

        const answer = await validate(omega, accounts.basic);

        expect(answer.status, answer.text).toBe(500);
        expect(answer.text).toContain(`${path.join(omega.cwd, 'defaults.js')} must be an ES module with one default export (`);
      },
    },
  ],
}));
