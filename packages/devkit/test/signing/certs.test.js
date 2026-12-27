/**
 * Where each Apple signing file sits inside a brand or its company.
 *
 * Nothing copies signing material into a target, so a file is read in place, the brand's own
 * over its company's, and a new one is filed in the company's folder. Each has its row in the
 * env schema. The derivation that reads two of them for a build lives in env.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/devkit/test');
const path = require('node:path');
const { heldFile } = require('@omega.js/config');

const TYPE = 'DEVELOPER_ID_APPLICATION_G2';

// Each file's row, what fills the blanks of its path, and that path inside the Apple folder
const APPLE_FILES = [
  ['APPLE_CERTIFICATE', { type: TYPE }, `certificates/${TYPE}.cer`],
  ['CSC_LINK', { type: TYPE }, `certificates/${TYPE}.p12`],
  ['APPLE_CERTIFICATE_REQUEST', { type: TYPE }, `csr/${TYPE}/request.csr`],
  ['APPLE_PRIVATE_KEY', { type: TYPE }, `csr/${TYPE}/private.key`],
  ['APPLE_API_KEY', { keyId: 'FIXKEY123' }, 'AuthKey_FIXKEY123.p8'],
  ['APPLE_PROFILE', { brandId: 'acme', type: 'MAC_APP_DISTRIBUTION', platform: 'MACOS' }, 'profiles/acme/MAC_APP_DISTRIBUTION/MACOS.mobileprovision'],
];

/** <file> of the Apple folder of the brand or the company under <root>. */
const inLevel = (root, level, file) => path.join(root, level, '.omega', 'certificates', 'apple', file);

describe('certs', () => {
  test('each Apple file is the brand\'s own, else its company\'s, and a new one is filed in the company\'s folder', () => {
    for (const [name, parts, file] of APPLE_FILES) {
      const root = writeTree({ [inLevel('', 'company', file)]: 'company bytes', [inLevel('', 'brand', file)]: 'brand bytes' }, 'omega-certs-');
      const found = (levels) => heldFile(name, { brandRoot: path.join(root, 'brand'), companyRoot: path.join(root, 'company'), ...levels, parts });

      assert.strictEqual(found().path, inLevel(root, 'brand', file), name);
      assert.strictEqual(found({ brandRoot: path.join(root, 'sibling') }).path, inLevel(root, 'company', file), name);

      const fresh = found({ brandRoot: path.join(root, 'sibling'), companyRoot: path.join(root, 'new-company') });
      assert.deepStrictEqual([fresh.path, fresh.home], [null, inLevel(root, 'new-company', file)], name);
    }
  });
});
