/**
 * Signing-tree READER tests.
 *
 * Nothing copies signing material into a target: `@omega.js/devkit/certs` answers
 * WHERE each file is, the brand over its company, and that is what these prove. The derivation
 * that reads it lives in env.test.js.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');

const { signingTree, certsSourceDir } = require('../../src/certs.js');

const TEMP_ROOT = path.join(__dirname, '..', '..', '.temp');

/** Stage a source root holding .omega/certificates/apple/. */
function stage(t) {
  const root = path.join(TEMP_ROOT, `certs-${process.pid}-${Math.random().toString(36).slice(2)}`);
  fs.rmSync(root, { recursive: true, force: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  return root;
}

describe('certs', () => {
  test('certs: the module exports the tree readers, and no delivery', () => {
    const certs = require('../../src/certs.js');

    assert.deepStrictEqual(Object.keys(certs).sort(), ['EXPIRY_WARN_DAYS', 'certificateExpiry', 'certsSourceDir', 'signingTree']);
  });

  test('signingTree: each file is the brand\'s own, else its company\'s, and is written where it is held', (t) => {
    const brandRoot = stage(t);
    const companyRoot = `${brandRoot}-company`;
    t.after(() => fs.rmSync(companyRoot, { recursive: true, force: true }));

    const both = 'certificates/DEVELOPER_ID_APPLICATION_G2.p12';
    const companyOnly = 'certificates/DEVELOPMENT.cer';
    const brandOnly = 'AuthKey_FIXKEY123.p8';
    for (const file of [both, companyOnly]) jetpack.write(path.join(certsSourceDir(companyRoot), file), 'company bytes');
    for (const file of [both, brandOnly]) jetpack.write(path.join(certsSourceDir(brandRoot), file), 'brand bytes');

    const tree = signingTree({ brandRoot, companyRoot });

    assert.deepStrictEqual(tree.find(both), { path: path.join(certsSourceDir(brandRoot), both), level: 'brand' });
    assert.deepStrictEqual(tree.find(companyOnly), { path: path.join(certsSourceDir(companyRoot), companyOnly), level: 'company' });
    assert.strictEqual(tree.path(companyOnly), path.join(certsSourceDir(companyRoot), companyOnly));
    assert.strictEqual(tree.path(brandOnly), path.join(certsSourceDir(brandRoot), brandOnly));
  });

  test('signingTree: a file no level holds is written to the company tree, or to the brand\'s when it has no company', (t) => {
    const brandRoot = stage(t);
    const companyRoot = `${brandRoot}-company`;
    const ofCompany = signingTree({ brandRoot, companyRoot });
    const alone = signingTree({ brandRoot, companyRoot: null });

    assert.strictEqual(ofCompany.find('certificates/NOPE.p12'), null);
    assert.strictEqual(ofCompany.path('certificates/NOPE.p12'), path.join(certsSourceDir(companyRoot), 'certificates/NOPE.p12'));
    assert.deepStrictEqual(ofCompany.dirs, [certsSourceDir(brandRoot), certsSourceDir(companyRoot)]);
    assert.strictEqual(alone.path('certificates/NOPE.p12'), path.join(certsSourceDir(brandRoot), 'certificates/NOPE.p12'));
    assert.deepStrictEqual(alone.dirs, [certsSourceDir(brandRoot)]);
  });
});
