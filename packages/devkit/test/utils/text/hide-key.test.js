/**
 * hideKey: the one function that takes a secret out of a text by its value, for the manager's
 * services, the git lanes and the backend's AI alike. Text in, the text that is safe to print out.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { hideKey } = require('@omega.js/devkit/hide-key');

// A key typed by hand can hold what a service escapes
const KEY = 'abc+def/ghi=';

const codesOf = (write) => [...KEY].map((char) => write(char.codePointAt(0))).join('');

describe('hideKey', () => {
  for (const [how, written] of [
    ['plainly', KEY],
    ['in capitals', KEY.toUpperCase()],
    ['percent-encoded', encodeURIComponent(KEY)],
    ['percent-encoded twice', encodeURIComponent(encodeURIComponent(KEY))],
    ['with its slash escaped for JSON', KEY.replaceAll('/', '\\/')],
    ['as the codes of JSON', codesOf((code) => `\\u${code.toString(16).padStart(4, '0')}`)],
    ['as the numbers of HTML', codesOf((code) => `&#${code};`)],
    ['as the hex numbers of HTML', codesOf((code) => `&#x${code.toString(16)};`)],
  ]) {
    test(`a key written ${how} is hidden at each place, and the words around it stay`, () => {
      assert.equal(hideKey(`"${written}" is no key: ${written}, sent twice`, KEY), '"***" is no key: ***, sent twice');
    });
  }

  test('a key that is missing or empty hides nothing', () => {
    for (const key of [undefined, null, '']) {
      assert.equal(hideKey('The value is not allowed', key), 'The value is not allowed', String(key));
    }
  });
});
