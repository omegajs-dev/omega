/**
 * The two GitHub clients the services build for themselves, the seo service's
 * `createSeoApi` and the repo service's `createGitHub`, run over a real `gh`
 * process: the recording stand-in, first on the PATH of the env each client is handed.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');

// A client that missed its `env` reaches no real `gh`
require('../lib/machine-floor.js');

const { createSeoApi } = require('../../src/services/seo/lib/gh-api.js');
const { createGitHub } = require('../../src/services/repo/lib/github.js');
const { missingPermissionsOf } = require('../lib/edge-fixture.js');

const OWNER = 'fixture-org';
const NO_ACCESS = { status: 1, stderr: 'gh: Resource not accessible by personal access token (HTTP 403)\n' };
// A repo whose own name holds a 404, behind a server that fails
const FAILING = 'tool-404';
const NOT_FOUND = { status: 1, stderr: 'gh: Not Found (HTTP 404)\n' };
const SERVER_ERROR = { status: 1, stderr: 'gh: Server Error (HTTP 502)\n' };
const TOOL = { [`api repos/${OWNER}/tool`]: { stdout: '{"name":"tool","private":false,"homepage":"https://fixture-brand.test"}\n' } };

describe('github-clients', { skip: NO_RECORDED_TOOLS }, () => {
  test('seo client: a write sends its words as they are and its JSON body on stdin', () => {
    const { env, calls } = recordTools({ gh: { api: { stdin: true, stdout: '{}\n' } } });
    const body = { message: 'Update "$(id)" `now`', content: 'IyBUb29s', sha: 'abc' };

    createSeoApi({ env: { ...env, ITEM_GH_TOKEN: 'item-token' } }).putContents(`${OWNER}/tool`, 'docs/READ ME.md', body, 'ITEM_GH_TOKEN');

    const [call, ...rest] = calls();
    assert.deepStrictEqual(rest, []);
    assert.deepStrictEqual(call.args, ['api', `repos/${OWNER}/tool/contents/docs/READ ME.md`, '-X', 'PUT', '--input', '-']);
    assert.deepStrictEqual(JSON.parse(call.stdin), body);
  });

  test('seo client: an item\'s token is that one call\'s GH_TOKEN, and the next call has the env\'s own', () => {
    const { env, calls } = recordTools({ gh: TOOL }, { keeps: ['GH_TOKEN'] });
    const api = createSeoApi({ env: { ...env, GH_TOKEN: 'walk-token', ITEM_GH_TOKEN: 'item-token' } });

    api.getRepo(`${OWNER}/tool`, 'ITEM_GH_TOKEN');
    api.getRepo(`${OWNER}/tool`);

    assert.deepStrictEqual(calls().map((call) => call.env.GH_TOKEN), ['item-token', 'walk-token']);
  });

  test('seo client: an item\'s own token GitHub refuses is named by its key, and the run\'s summary lists it', (t) => {
    const { env } = recordTools({ gh: { [`api repos/${OWNER}/tool/topics`]: NO_ACCESS } });
    const run = { ...env, GH_TOKEN: 'walk-token', ITEM_GH_TOKEN: 'item-token' };
    let line;

    assert.throws(() => createSeoApi({ env: run }).getTopics(`${OWNER}/tool`, 'ITEM_GH_TOKEN'), ({ message }) => {
      line = message;
      return message.startsWith('ITEM_GH_TOKEN is missing the permission "repo"') && message.includes('Add it at https://github.com/settings/tokens ');
    });

    const missing = missingPermissionsOf(t, run);
    assert.ok(missing.includes(line), missing);
    assert.ok(!missing.includes('needs in all'), 'that key does the item\'s work alone, so the list of GH_TOKEN is not its');
  });

  test('seo client: a repo GitHub has is its record, and one it lacks is null', () => {
    const api = createSeoApi({ env: recordTools({ gh: { ...TOOL, [`api repos/${OWNER}/missing`]: NOT_FOUND } }).env });

    assert.strictEqual(api.getRepo(`${OWNER}/tool`).homepage, 'https://fixture-brand.test');
    assert.strictEqual(api.getRepo(`${OWNER}/missing`), null);
  });

  test('seo client: a server error is raised, though the repo\'s own name holds a 404', () => {
    const api = createSeoApi({ env: recordTools({ gh: { [`api repos/${OWNER}/${FAILING}`]: SERVER_ERROR } }).env });

    assert.throws(() => api.getRepo(`${OWNER}/${FAILING}`), { message: /Server Error/ });
  });

  test('seo client: a repo GitHub finds no star on has none, and a star it cannot tell of is raised', () => {
    const starred = (name) => `api user/starred/${OWNER}/${name}`;
    const api = createSeoApi({ env: recordTools({ gh: { [starred('missing')]: NOT_FOUND, [starred(FAILING)]: SERVER_ERROR } }).env });

    assert.strictEqual(api.isStarred(`${OWNER}/tool`), true);
    assert.strictEqual(api.isStarred(`${OWNER}/missing`), false);
    assert.throws(() => api.isStarred(`${OWNER}/${FAILING}`), { message: /Server Error/ });
  });

  test('seo client: a body that is not JSON raises the JSON error', () => {
    const { env } = recordTools({ gh: { [`api repos/${OWNER}/tool`]: { stdout: '<html>Bad gateway</html>\n' } } });

    assert.throws(() => createSeoApi({ env }).getRepo(`${OWNER}/tool`), { name: 'SyntaxError' });
  });

  test('repo client: an account reads as its record, and one GitHub lacks is null', () => {
    const { env } = recordTools({
      gh: {
        [`api users/${OWNER}`]: { stdout: '{"login":"fixture-org","type":"Organization"}\n' },
        'api users/missing': NOT_FOUND,
      },
    });
    const github = createGitHub({ env });

    assert.strictEqual(github.getUser(OWNER).type, 'Organization');
    assert.strictEqual(github.getUser('missing'), null);
  });

  test('repo client: a missing repo is created through the env\'s own gh', () => {
    const { env, calls } = recordTools({ gh: { [`api repos/${OWNER}/fresh`]: NOT_FOUND } });

    const result = createGitHub({ env }).ensureRepo({ owner: OWNER, name: 'fresh', private: false, description: 'A "fresh" $(id)' });

    assert.strictEqual(result.created, true);
    assert.deepStrictEqual(calls().map((call) => call.args), [
      ['api', `repos/${OWNER}/fresh`],
      ['repo', 'create', `${OWNER}/fresh`, '--public', '--description', 'A "fresh" $(id)'],
    ]);
  });

  test('repo client: a server error is raised, though the repo\'s or the owner\'s own name holds a 404', () => {
    const { env } = recordTools({ gh: { [`api repos/${OWNER}/${FAILING}`]: SERVER_ERROR, 'api users/org-404': SERVER_ERROR } });
    const github = createGitHub({ env });

    assert.throws(() => github.getRepo(OWNER, FAILING), { message: /Server Error/ });
    assert.throws(() => github.getUser('org-404'), { message: /Server Error/ });
  });
});
