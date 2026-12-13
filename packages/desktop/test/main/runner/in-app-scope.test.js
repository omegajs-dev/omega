// The main layer loads the whole suite file inside the Electron main process, so a
// frame's case reaches the names the file declares outside `fn`.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const FILE_NAME = 'declared by the file';
const fileHelper = (word) => `${word} through the file's helper`;

describe('main frame scope', () => {
  inApp('main', ({ test }) => {
    test('a case in the app reaches a name and a function the file declares outside fn', () => ({
      electron: typeof process.versions.electron,
      name: FILE_NAME,
      helped: fileHelper('called'),
    }), ({ electron, name, helped }) => {
      assert.equal(electron, 'string');
      assert.equal(name, 'declared by the file');
      assert.equal(helped, 'called through the file\'s helper');
    });
  });
});
