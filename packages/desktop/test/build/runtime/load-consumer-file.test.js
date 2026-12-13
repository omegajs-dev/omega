// Build-layer test for src/utils/load-consumer-file.js, the loader behind the tray,
// menu and context-menu integrations: an integration written as CommonJS, with
// `module.exports`, is refused by name instead of loaded. The ES module side runs
// in the real app, in test/boot/integration-esm.test.js.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/desktop/test');

const loadConsumerFile = require(path.join(__dirname, '..', '..', '..', 'dist', 'utils', 'load-consumer-file.js'));

const REFUSAL = 'must be an ES module with one default export (export default async (...) => {})';

describe('load-consumer-file: a module.exports integration is refused', () => {
  test('a module.exports tray integration is refused, naming the file and the form it must take', async () => {
    const tmp = mkTmp('desktop-integration-');
    const file = path.join(tmp, 'src', 'integrations', 'tray', 'index.js');

    fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"desktop-integration-consumer"}');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'module.exports = ({ tray }) => { tray.useDefaults(); };\n');

    let error = null;
    try {
      await loadConsumerFile(file);
    } catch (e) {
      error = e;
    }

    assert.notStrictEqual(error, null, 'the old form never loads');
    const refusal = `${path.join('integrations', 'tray', 'index.js')} ${REFUSAL}`;
    assert.ok(error.message.includes(refusal), `expected ${JSON.stringify(error.message)} to include ${JSON.stringify(refusal)}`);
  });
});
