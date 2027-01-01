/**
 * Test: a route of a company answers at `/omega/company/<name>` on each of its brands, in that
 * brand and with that brand's keys, and nothing but the company's routes answers there. Where
 * a brand has a route of its own under that name, the company's takes nothing of it over.
 *
 * Each case stages brands of its own and boots each one's `dist/` on the keys the stage put
 * into it, so a request takes the way it takes on a deployed backend. Nothing here needs an
 * emulator: who calls is told by the admin key alone.
 */
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { parse } = require('dotenv');
const jetpack = require('fs-jetpack');
const { dispatch } = require('../../dist/omega/router.js');
const customServer = require('../../dist/omega/server.js');
const { stageFunctions } = require('../../dist/cli/utils/stage-functions.js');
const { ENV_FILE } = require('../../dist/vendor/devkit/env-file.js');
const { bootOmega } = require('../lib/_boot-omega.js');
const { SHARED, under, addBrand, seedBrand } = require('../lib/_company-brand.js');
const { serveOnce } = require('../lib/_handler-cases.js');
const { describe, test, ownEnv } = require('@omega.js/backend/test');

const ADDRESS = '/omega/company/articles';
const ARTICLE = { title: 'Good morning' };

/** A route `articles` that says who wrote it, with a schema that asks for a title. */
const articlesFrom = (who) => ({
  'routes/articles/post.js': `export default async ({ ctx, data }) => ctx.respond({ from: '${who}', title: data.title });\n`,
  'schemas/articles/post.js': "export default () => ({ title: { type: 'string', required: true } });\n",
});

/** What articlesFrom's route answers to ARTICLE. */
const answerOf = (who) => ({ status: 200, text: `{"from":"${who}","title":"Good morning"}` });

/**
 * Stage a brand's backend and boot it from its `dist/`, on the keys in there.
 * @param {{ targetDir: string }} brand - As seedBrand answers it
 * @param {Object<string, string>} [env] - Vars set over those keys
 * @returns {object} The instance
 */
function bootStaged({ targetDir }, env) {
  const { distDir } = stageFunctions({ projectDir: targetDir });
  const keys = parse(fs.readFileSync(path.join(distDir, ENV_FILE)));

  return bootOmega(undefined, { cwd: distDir, env: ownEnv({ ...keys, ...env }) });
}

/** One request to omega's function of a backend: a POST of ARTICLE, unless `request` says otherwise. */
const ask = (omega, address, request = { method: 'POST', body: ARTICLE }) => serveOnce((req, res) => dispatch(omega, req, res), { path: address, ...request });

/** One POST of ARTICLE to the brand's own function for its route `articles`, as its `src/index.js` runs that. */
const askOwn = (omega) => serveOnce((req, res) => omega.routes.run('articles', { req, res }), { path: '/articles', method: 'POST', body: ARTICLE });

// A backend that runs as a server
const AS_SERVER = { targets: { backend: { type: 'backend', projectType: 'custom' } } };

/**
 * Stage such a backend and run its server, until the case ends.
 * @param {object} t - The case's context
 * @param {{ targetDir: string }} brand - As seedBrand answers it
 * @returns {Promise<function(string, string): Promise<{ status: number, text: string }>>} Sends one
 *   request there, by method and address: a POST carries ARTICLE
 */
async function serveStaged(t, brand) {
  // Port 0 is whichever one is free
  const omega = bootStaged(brand, { PORT: '0' });
  const online = once(omega, 'online');

  customServer.start(omega, omega.options);
  await online;
  const { server } = omega.server;
  t.after(() => server.close());

  return async (method, address) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${address}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(ARTICLE) : undefined,
    });

    return { status: response.status, text: await response.text() };
  };
}

describe('a company\'s route on its brands', () => {
  test('answers-at-its-address-and-input-its-schema-refuses-is-a-400', async () => {
    const omega = bootStaged(seedBrand({ companyFiles: under(SHARED, articlesFrom('company')) }));

    assert.deepStrictEqual(await ask(omega, ADDRESS), answerOf('company'));
    assert.deepStrictEqual(await ask(omega, `${ADDRESS}/`), answerOf('company'));
    assert.strictEqual((await ask(omega, ADDRESS, { method: 'POST', body: {} })).status, 400);
  });

  test('the-brands-own-file-answers-there-where-it-has-one', async () => {
    const omega = bootStaged(seedBrand({
      companyFiles: under(SHARED, articlesFrom('company')),
      targetFiles: { 'src/routes/articles/post.js': articlesFrom('brand')['routes/articles/post.js'] },
    }));

    assert.deepStrictEqual(await ask(omega, ADDRESS), answerOf('brand'));
  });

  test('the-admin-key-of-one-brand-is-an-admin-there-and-nobody-at-another-brand-of-the-company', async () => {
    const first = seedBrand({
      companyFiles: under(SHARED, {
        'routes/caller/get.js': 'export default async ({ ctx, user }) => ctx.respond({ admin: Boolean(user.roles.admin), signedIn: user.authenticated });\n',
        'schemas/caller/get.js': 'export default () => ({});\n',
      }),
      brandEnv: 'OMEGA_ADMIN_KEY="key-of-the-first"\n',
    });
    const second = addBrand(first.root, { id: 'fixture-two', brandEnv: 'OMEGA_ADMIN_KEY="key-of-the-second"\n' });

    const answers = [];
    for (const brand of [first, second]) {
      const { text } = await ask(bootStaged(brand), '/omega/company/caller', { headers: { 'omega-admin-key': 'key-of-the-first' } });
      answers.push(text);
    }

    assert.deepStrictEqual(answers, ['{"admin":true,"signedIn":true}', '{"admin":false,"signedIn":false}']);
  });

  test('nothing-but-the-companys-routes-answers-there-and-a-method-it-has-no-file-for-is-a-405', async () => {
    const own = articlesFrom('brand');
    const omega = bootStaged(seedBrand({
      companyFiles: under(SHARED, articlesFrom('company')),
      targetFiles: {
        'src/routes/notes/post.js': own['routes/articles/post.js'],
        'src/schemas/notes/post.js': own['schemas/articles/post.js'],
      },
    }));

    const statuses = {};
    for (const [method, address] of [
      ['POST', ADDRESS],
      ['POST', '/omega/company/notes'],
      ['POST', '/omega/company/nothing'],
      ['POST', '/omega/articles'],
      ['DELETE', ADDRESS],
    ]) {
      statuses[`${method} ${address}`] = (await ask(omega, address, { method, body: ARTICLE })).status;
    }

    assert.deepStrictEqual(statuses, {
      'POST /omega/company/articles': 200,
      'POST /omega/company/notes': 404,
      'POST /omega/company/nothing': 404,
      'POST /omega/articles': 404,
      'DELETE /omega/company/articles': 405,
    });
  });

  test('one-under-the-test-folder-answers-in-a-test-and-is-a-404-in-production', async () => {
    const omega = bootStaged(seedBrand({
      companyFiles: under(SHARED, {
        'routes/test/ping/get.js': 'export default async ({ ctx }) => ctx.respond({ ping: true });\n',
        'schemas/test/ping/get.js': 'export default () => ({});\n',
      }),
    }));

    const statuses = {};
    // The instance reads its env live, so the one backend is asked in both
    for (const environment of ['testing', 'production']) {
      omega.options.env.OMEGA_ENVIRONMENT = environment;
      statuses[environment] = (await ask(omega, '/omega/company/test/ping', {})).status;
    }

    assert.deepStrictEqual(statuses, { testing: 200, production: 404 });
  });

  test('a-backend-that-runs-as-a-server-answers-at-the-same-address-and-at-no-address-of-the-brands-own', async (t) => {
    const send = await serveStaged(t, seedBrand({ companyFiles: under(SHARED, articlesFrom('company')), brandConfig: AS_SERVER }));

    assert.deepStrictEqual(await send('POST', ADDRESS), answerOf('company'));
    assert.strictEqual((await send('POST', '/articles')).status, 404);
  });

  test('on-a-server-the-brands-own-address-is-open-while-it-has-a-route-file-there-and-a-helper-file-is-none', async (t) => {
    const brand = seedBrand({
      companyFiles: under(SHARED, { ...articlesFrom('company'), 'routes/articles/words.js': "export const hello = 'company';\n" }),
      brandConfig: AS_SERVER,
      targetFiles: under('src', {
        'routes/articles/get.js': "export default async ({ ctx }) => ctx.respond({ from: 'brand' });\n",
        'schemas/articles/get.js': 'export default () => ({});\n',
        'routes/articles/words.js': "export const hello = 'brand';\n",
      }),
    });

    const both = await serveStaged(t, brand);
    assert.deepStrictEqual(await both('GET', '/articles'), { status: 200, text: '{"from":"brand"}' });
    // A route of the brand's gains the methods only the company has
    assert.deepStrictEqual(await both('POST', '/articles'), answerOf('company'));
    assert.deepStrictEqual(await both('POST', ADDRESS), answerOf('company'));

    // First its helper alone is left, then nothing
    for (const gone of ['routes/articles/get.js', 'routes/articles/words.js']) {
      jetpack.remove(path.join(brand.targetDir, 'src', gone));
      const send = await serveStaged(t, brand);

      assert.strictEqual((await send('GET', '/articles')).status, 404, `GET without ${gone}`);
      assert.strictEqual((await send('POST', '/articles')).status, 404, `POST without ${gone}`);
      assert.deepStrictEqual(await send('POST', ADDRESS), answerOf('company'), `without ${gone}`);
    }
  });

  // It has no name, so no address either; the helper beside it is still there for the others
  test('on-a-server-a-route-file-right-under-the-companys-routes-folder-does-not-answer-at-the-root', async (t) => {
    const root = "export default async ({ ctx }) => ctx.respond({ from: 'company' });\n";
    const send = await serveStaged(t, seedBrand({
      companyFiles: under(SHARED, {
        ...articlesFrom('company'),
        'routes/index.js': root,
        'routes/get.js': root,
        'routes/words.js': "export const who = 'company';\n",
        'routes/articles/post.js': "import { who } from '../words.js';\n\nexport default async ({ ctx, data }) => ctx.respond({ from: who, title: data.title });\n",
      }),
      brandConfig: AS_SERVER,
    }));

    assert.strictEqual((await send('GET', '/')).status, 404);
    assert.strictEqual((await send('POST', '/')).status, 404);
    assert.deepStrictEqual(await send('POST', ADDRESS), answerOf('company'));
  });

  // The backend looks for `post.js` before `index.js`, so the company's file would answer first
  test('a-brands-index-js-serves-every-method-of-its-route-and-the-companys-file-for-one-takes-none-over', async () => {
    const brand = seedBrand({ companyFiles: under(SHARED, articlesFrom('company')) });
    // The company's files stand in dist/ before the brand has a route of its own
    stageFunctions({ projectDir: brand.targetDir });
    const own = articlesFrom('brand');
    jetpack.write(path.join(brand.targetDir, 'src/routes/articles/index.js'), own['routes/articles/post.js']);
    jetpack.write(path.join(brand.targetDir, 'src/schemas/articles/index.js'), own['schemas/articles/post.js']);

    const omega = bootStaged(brand);

    assert.deepStrictEqual(await askOwn(omega), answerOf('brand'));
    assert.deepStrictEqual(await ask(omega, ADDRESS), answerOf('brand'));
  });

  test('a-brands-schema-index-js-judges-the-brands-own-route-and-the-companys-schema-the-companys-route', async () => {
    const companyFiles = under(SHARED, {
      ...articlesFrom('company'),
      'schemas/articles/post.js': "export default () => ({ headline: { type: 'string', required: true } });\n",
    });
    const schema = { 'src/schemas/articles/index.js': "export default () => ({ title: { type: 'string' } });\n" };

    const answering = bootStaged(seedBrand({
      companyFiles,
      targetFiles: { ...schema, 'src/routes/articles/post.js': articlesFrom('brand')['routes/articles/post.js'] },
    }));
    assert.deepStrictEqual(await askOwn(answering), answerOf('brand'));

    // This brand answers another method alone, so the POST is the company's with its schema
    const reading = bootStaged(seedBrand({
      companyFiles,
      targetFiles: { ...schema, 'src/routes/articles/get.js': 'export default async ({ ctx }) => ctx.respond({});\n' },
    }));
    assert.strictEqual((await ask(reading, ADDRESS)).status, 400);
  });
});
