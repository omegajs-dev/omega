/**
 * Test: a company's backend code in the `dist/` of each of its brands. A build takes the
 * routes, schemas, hooks and jobs of `company/targets/<target>/src/`, each file the brand has
 * none of its own for, and writes the list of the company's routes. Nothing else in that
 * folder leaves it, and a company's file that loads a package the brand's backend does not
 * list stops the build.
 *
 * Each case stages a brand of its own on disk, as `omega build` does.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const jetpack = require('fs-jetpack');
const { stageFunctions } = require('../../../dist/cli/utils/stage-functions.js');
const { readFiles } = require('../../../dist/vendor/devkit/mirror-files.js');
const { SHARED, under, seedCompany, addBrand, seedBrand, watchStage } = require('../../lib/_company-brand.js');
const { before, describe, test, mkTmp, ownEnv, SPAWN_TIMEOUT } = require('@omega.js/backend/test');

// Where a brand's target keeps its own code
const OWN = 'src';

const POST = 'routes/articles/post.js';

// One of each kind the four folders hold, by its path in there. The helper beside the route
// is not plain ASCII and ends its line as Windows does, and stays so
const CODE = {
  [POST]: "import { title } from './words.js';\n\nexport default async ({ ctx }) => ctx.respond({ title });\n",
  'routes/articles/words.js': "export const title = 'Grüße';\r\n",
  'routes/articles/publish/post.js': 'export default async ({ ctx }) => ctx.respond({});\n',
  'schemas/articles/post.js': 'export default () => ({});\n',
  'hooks/auth/on-signup.js': 'export default async () => {};\n',
  'hooks/cron/daily/import-articles.js': 'export default async ({ ctx }) => ctx.log("daily");\n',
  'jobs/import-articles.js': 'export default async ({ ctx }) => ctx.log("job");\n',
};
const ROUTES = ['articles', 'articles/publish'];

const NO_CODE = { routes: undefined, code: {} };

/** Stage a brand's target, and answer its `dist/`. */
const stage = ({ targetDir }, options) => stageFunctions({ projectDir: targetDir, ...options }).distDir;

/** A route file that loads what `loads` says, a line each. */
const routeWith = (...loads) => [...loads, 'export default async ({ ctx }) => ctx.respond({});', ''].join('\n');

describe('a company\'s backend code in a brand\'s dist', () => {
  // What dist/ holds with no code of a company and none of the brand's
  let plain;

  before(() => {
    plain = Object.keys(readFiles(stage(seedBrand())));
  });

  /** The code in a target's `dist/` now, by path, and the list of the company's routes beside it. The brand's own list is no code. */
  function held({ targetDir }) {
    const { 'company-routes.json': list, ...files } = readFiles(path.join(targetDir, 'dist'));
    const code = Object.entries(files).filter(([file]) => ![...plain, 'brand-routes.json'].includes(file)).map(([file, bytes]) => [file, String(bytes)]);

    return { routes: list && JSON.parse(list), code: Object.fromEntries(code) };
  }

  test('each-file-of-the-four-folders-lands-at-its-path-as-the-company-wrote-it-beside-the-list-of-the-routes', () => {
    const brand = seedBrand({ companyFiles: under(SHARED, CODE) });

    stage(brand);

    assert.deepStrictEqual(held(brand), { routes: ROUTES, code: CODE });
  });

  test('a-file-the-brand-has-too-is-the-brands-and-the-companys-others-of-that-folder-stand-beside-it', () => {
    const own = { [POST]: 'export default async ({ ctx }) => ctx.respond("own");\n', 'hooks/auth/on-signup.js': 'export default async () => "own";\n' };
    const brand = seedBrand({ companyFiles: under(SHARED, CODE), targetFiles: under(OWN, own) });

    stage(brand);

    assert.deepStrictEqual(held(brand), { routes: ROUTES, code: { ...CODE, ...own } });
  });

  // A key, a rules file or an entry file of the company's would change what the brand uploads
  test('whatever-else-stands-in-the-companys-folder-changes-nothing-in-dist', () => {
    const brand = seedBrand();
    const without = readFiles(stage(brand));
    for (const [file, text] of Object.entries({
      [`${SHARED}/${POST}`]: CODE[POST],
      [`${SHARED}/index.js`]: 'module.exports = {};\n',
      [`${SHARED}/mcp.js`]: 'export default [];\n',
      [`${SHARED}/defaults.js`]: 'export default () => ({});\n',
      [`${SHARED}/events/items/on-create.js`]: 'export default async () => {};\n',
      [`${SHARED}/connections/acme.js`]: 'export default {};\n',
      [`${SHARED}/public/404.html`]: 'of the company\n',
      [`${SHARED}/routes/articles/.env`]: 'KEY_AMONG_THE_CODE="1"\n',
      [`${SHARED}/.env`]: 'KEY_BESIDE_THE_CODE="1"\n',
      'targets/backend/.env': 'KEY_OF_THE_TARGET="1"\n',
      'targets/backend/package.json': '{ "name": "company-backend", "dependencies": { "ky": "1.0.0" } }\n',
      'targets/backend/service-account.json': '{ "client_email": "nobody@example.com" }\n',
      'targets/backend/firestore.rules': 'match /articles/{id} { allow read: if true; }\n',
    })) jetpack.write(path.join(brand.companyRoot, file), text);

    const { 'company-routes.json': list, [POST]: route, ...others } = readFiles(stage(brand));

    assert.strictEqual(String(route), CODE[POST]);
    assert.deepStrictEqual(JSON.parse(list), ['articles']);
    assert.deepStrictEqual(others, without);
  });

  test('a-brand-of-no-company-and-one-of-another-company-get-none-of-it-and-no-list', () => {
    for (const company of [undefined, { id: 'other-co' }]) {
      const brand = seedBrand({ companyFiles: under(SHARED, CODE), brandConfig: { company } });
      seedCompany(brand.root, { id: 'other-co', files: { 'themes/plain/_theme.js': 'export default {};\n' } });

      stage(brand);

      assert.deepStrictEqual(held(brand), NO_CODE, `company: ${JSON.stringify(company)}`);
    }
  });

  test('the-company-brand-itself-runs-the-code-of-its-own-company-folder', () => {
    const { root } = seedBrand({ companyFiles: under(SHARED, CODE) });
    const itself = addBrand(root, { id: 'fixture-co', brandConfig: { company: { id: 'self' } } });

    stage(itself);

    assert.deepStrictEqual(held(itself), { routes: ROUTES, code: CODE });
  });

  test('a-backend-target-called-api-takes-the-folder-of-that-name-and-nothing-of-the-one-called-backend', () => {
    const forApi = { [POST]: CODE[POST] };
    const brand = seedBrand({
      targetName: 'api',
      companyFiles: { ...under('targets/api/src', forApi), ...under(SHARED, { 'routes/notes/get.js': routeWith(), 'jobs/import-articles.js': CODE['jobs/import-articles.js'] }) },
    });

    stage(brand);

    assert.deepStrictEqual(held(brand), { routes: ['articles'], code: forApi });
  });

  test('a-file-deleted-at-the-company-is-gone-after-the-next-stage-and-where-the-brands-own-was-deleted-the-companys-stands', () => {
    const brand = seedBrand({ companyFiles: under(SHARED, CODE), targetFiles: under(OWN, { [POST]: routeWith('// the brand\'s own') }) });
    stage(brand);

    // Its folder stays, empty: a folder with no script in it is no route
    const deleted = 'routes/articles/publish/post.js';
    jetpack.remove(path.join(brand.companyRoot, SHARED, deleted));
    jetpack.remove(path.join(brand.targetDir, OWN, POST));
    stage(brand);

    const left = Object.fromEntries(Object.entries(CODE).filter(([file]) => file !== deleted));
    assert.deepStrictEqual(held(brand), { routes: ['articles'], code: left });
  });

  test('a-file-that-loads-a-package-the-brand-lists-a-part-of-node-a-file-beside-it-and-omegas-own-package-is-taken', () => {
    const loading = [
      "import fs from 'node:fs';",
      "import { readFile } from 'fs/promises';",
      "import ky from 'ky';",
      "import { title } from './words.js';",
      '',
      "export default async ({ ctx, omega }) => ctx.respond({ id: omega.require('uuid').v4(), title });",
      '',
    ].join('\n');
    const brand = seedBrand({
      companyFiles: under(SHARED, { ...CODE, [POST]: loading }),
      targetFiles: { 'package.json': JSON.stringify({ name: 'fixture-backend', dependencies: { ky: '1.0.0' } }) },
    });

    stage(brand);

    assert.strictEqual(held(brand).code[POST], loading);
  });

  test('a-file-that-loads-a-package-the-brand-does-not-list-to-run-with-stops-the-stage-by-file-line-and-package-and-dist-stays', () => {
    const brand = seedBrand({
      companyFiles: under(SHARED, CODE),
      targetFiles: { 'package.json': JSON.stringify({ name: 'fixture-backend', devDependencies: { 'only-to-develop': '1.0.0' } }) },
    });
    const lastGood = readFiles(stage(brand));
    jetpack.write(path.join(brand.companyRoot, SHARED, POST), routeWith(
      "import fs from 'node:fs';",
      "import ky from 'ky';",
      "import dev from 'only-to-develop';",
      "import { v4 } from 'uuid';",
    ));

    assert.throws(() => stage(brand), ({ message }) => {
      const [first, ...findings] = message.split('\n');
      const file = path.join('company', SHARED, POST);
      const wanted = [[2, 'ky', ''], [3, 'only-to-develop', ''], [4, 'uuid', ", or load omega's copy with omega.require('uuid')"]];

      assert.strictEqual(first, "The company's backend code needs a package this backend does not have.");
      assert.strictEqual(findings.length, wanted.length, message);
      for (const [at, [line, name, ending]] of wanted.entries()) {
        assert.ok(findings[at].includes(`${file}:${line}: "${name}". Add it to "dependencies" in `), findings[at]);
        assert.ok(findings[at].endsWith(`package.json and run npm install at the brand root${ending}`), findings[at]);
      }
      return true;
    });
    assert.deepStrictEqual(readFiles(path.join(brand.targetDir, 'dist')), lastGood);

    // A project used alone has one package.json, at its own root
    const alone = path.join(brand.root, 'alone');
    jetpack.write(path.join(alone, 'config', 'omega.json5'), { brand: { id: 'alone', name: 'Alone' }, company: { id: 'fixture-co' } });
    jetpack.write(path.join(alone, 'package.json'), { name: 'alone' });
    jetpack.write(path.join(alone, 'src', 'index.js'), '// entry\n');
    assert.throws(() => stage({ targetDir: alone }), /"ky"\. Add it to "dependencies" in package\.json and run npm install at the project root/);
  });

  // What the brand's own file loads is the brand's to answer for, as in any brand
  test('a-file-with-a-missing-package-stops-nothing-where-the-brands-own-replaces-it', () => {
    const own = routeWith('// the brand\'s own', "import ky from 'ky';");
    const brand = seedBrand({
      companyFiles: under(SHARED, { ...CODE, [POST]: routeWith("import ky from 'ky';") }),
      targetFiles: under(OWN, { [POST]: own }),
    });

    stage(brand);

    assert.deepStrictEqual(held(brand), { routes: ROUTES, code: { ...CODE, [POST]: own } });
  });

  test('a-running-watch-takes-a-file-put-into-a-folder-that-was-not-there-one-that-is-changed-and-one-in-a-new-folder', async (t) => {
    // The company has no folder for a target yet
    const brand = seedBrand();
    stage(brand, { environment: 'development' });
    const lines = watchStage(t, brand.targetDir);

    for (const [file, text] of [[POST, routeWith()], [POST, routeWith('// changed')], ['routes/articles/publish/post.js', routeWith()]]) {
      lines.length = 0;
      jetpack.write(path.join(brand.companyRoot, SHARED, file), text);

      await t.waitFor(() => assert.strictEqual(held(brand).code[file], text), { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual([...new Set(lines)], ['Re-staged dist/ (company src changed)'], file);
    }
  });

  test('the-computer-of-a-deploy-which-knows-no-brand-builds-the-same-from-the-folder-the-snapshot-carried', () => {
    const brand = seedBrand({ companyFiles: under(SHARED, CODE) });
    const carried = path.join(brand.brandRoot, 'config', 'company-resolved');
    jetpack.move(path.join(brand.companyRoot, 'targets'), path.join(carried, 'targets'));
    jetpack.write(`${carried}.json5`, {
      config: {},
      company: { id: 'fixture-co', name: 'Fixture Co', url: 'https://fixture-co.test', images: {}, credit: true, cloud: { config: {} }, webhooks: true },
    });

    stage(brand, { env: ownEnv({ OMEGA_HOME: mkTmp('omega-no-brands-') }) });

    assert.deepStrictEqual(held(brand), { routes: ROUTES, code: CODE });
  });
});
