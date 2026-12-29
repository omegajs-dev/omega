/**
 * `scriptJson(value)`: JSON as it is printed into a page's script. A browser ends
 * a script at the first `</script>` it reads, and reads past the real end after a
 * `<!--` with a `<script`, so no `<` of a value may stand in it as one.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { scriptJson } = require('../../../src/modules/script-json.js');

describe('script-json', () => {
  for (const text of ['a </script> b', 'a <!-- <script> b']) {
    test(`${JSON.stringify(text)} has no "<" left in the script, and reads there as it was written`, () => {
      const json = scriptJson(text);

      assert.ok(!json.includes('<'), json);
      assert.strictEqual(JSON.parse(json), text);
    });
  }
});
