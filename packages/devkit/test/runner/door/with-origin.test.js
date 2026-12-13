/**
 * `withOrigin(dir, url)` from the door: the folder becomes a real work tree
 * whose `origin` is the URL as given, and a git run that fails throws.
 */
const assert = require('node:assert/strict');
const { describe, test, mkTmp, runOk, withOrigin } = require('@omega.js/devkit/test');

describe('withOrigin', () => {
  test('makes the folder a work tree whose origin is the full URL given, and answers the folder', () => {
    const dir = mkTmp('omega-with-origin-');

    assert.strictEqual(withOrigin(dir, 'git@github.com:Acme-Org/acme-site.git'), dir);
    assert.strictEqual(runOk('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree']), 'true\n');
    assert.strictEqual(runOk('git', ['-C', dir, 'remote', 'get-url', 'origin']), 'git@github.com:Acme-Org/acme-site.git\n');
  });

  test('a second origin on the same folder throws the failed git run', () => {
    const dir = withOrigin(mkTmp('omega-with-origin-'), 'https://github.com/Acme-Org/acme-omega.git');

    assert.throws(() => withOrigin(dir, 'https://github.com/Other-Org/acme-omega.git'), {
      message: /^git -C .+ remote add origin https:\/\/github\.com\/Other-Org\/acme-omega\.git failed: status 3,/,
    });
  });
});
