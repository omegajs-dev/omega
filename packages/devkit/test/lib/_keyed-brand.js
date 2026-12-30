/**
 * keyedBrand(targets, options): a brand whose keys a deploy sends to its repo, for the suites
 * about what GitHub keeps of them. The brand, its company and the machine that holds both are
 * folders of the case's own, and its `gh` is a stand-in that notes each call: nothing here can
 * reach a real repo.
 */
const path = require('node:path');
const { mkTmp, ownEnv, runOk, withOrigin, writeTree } = require('@omega.js/devkit/test');
const { recordTools } = require('@omega.js/devkit/test/recorded-tools');
const { recordBrand, serializeEnv } = require('@omega.js/config');

const { CI_FLAGS } = require('../../src/ci.js');

// The repo the brand's config derives, which its checkout's origin is
const SOURCE = 'acme/my-brand-omega';

// The keys omega makes for a backend, which its deploy does not go without
const MADE_KEYS = {
  OMEGA_ADMIN_KEY: 'made-up-admin',
  OMEGA_WEBHOOK_KEY: 'made-up-webhook',
  OMEGA_NAMESPACE: 'made-up-namespace',
  UNSUBSCRIBE_HMAC_KEY: 'made-up-hmac',
};

// The config line of a real Google project of its own, which a brand with an edge key has
const LIVE_PROJECT = "cloud: { provider: 'firebase', config: { projectId: 'my-brand-live' } },";

/** A target's manifest, its omega linked to a folder, so no deploy looks for a newer one. */
const manifestOf = (name, type) => JSON.stringify({
  name: `my-brand-${name}`, private: true, ...(type !== 'custom' && { dependencies: { [`@omega.js/${type}`]: `file:../../../omega/packages/${type}` } }),
});

/** An env of a computer of its own, which knows the company `acme-co` when its `company/` folder holds `files`. */
function computer(PATH, files) {
  const env = { ...ownEnv([...CI_FLAGS, 'GH_TOKEN', 'GITHUB_TOKEN']), OMEGA_HOME: mkTmp('devkit-keyed-home-'), PATH };
  if (!files) return env;

  const root = writeTree({
    'config/omega.json5': "{ brand: { id: 'acme-co' }, company: { id: 'self' } }",
    'company/config/omega.json5': '{}',
    ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`company/${file}`, text])),
  }, 'devkit-keyed-company-');
  recordBrand({ id: 'acme-co', root, name: 'Acme Co', url: 'https://acme.test' }, { env });

  return env;
}

/**
 * @param {Object<string, string>} targets - Each target's name to its type
 * @param {object} [options] - `keys`, what its `.env` holds, `null` for no file; `held`, the names of the secrets its
 *   repo holds; `lines`, more of its config; `owner`, its repo's, `null` for a config that names no repo; `git`, whether
 *   its folder is a checkout, and `origin`, that checkout's, `null` for none; `files`, more files by their path;
 *   `company`, the files of its company's folder, for a computer that knows `acme-co`; `answers`, what its `gh` says in
 *   place of its usual, as `recordTools` takes it; and `alone`, whether its root is the one target, with no `targets/`
 * @returns {{ root: string, dirOf: function(string): string, env: object, gh: function(): string[] }} Its root, a
 *   target's folder by name, the env to run with, and each `gh` call so far, as the words behind `gh`
 */
function keyedBrand(targets, { keys = {}, held = [], lines = '', owner = 'acme', git = true, origin = `git@github.com:${SOURCE}.git`, files = {}, company, answers = {}, alone = false } = {}) {
  const manifests = Object.entries(targets).map(([name, type]) => [alone ? 'package.json' : `targets/${name}/package.json`, manifestOf(name, type)]);
  const root = writeTree({
    'config/omega.json5': `{
      brand: { id: 'my-brand', name: 'My Brand', url: 'https://my-brand.test' },
      ${owner === null ? '' : `repo: { owner: '${owner}' },`}
      ${lines}
      targets: { ${Object.entries(targets).map(([name, type]) => `${name}: { type: '${type}' }`).join(', ')} },
    }`,
    'package.json': JSON.stringify({ name: 'my-brand', private: true, workspaces: ['targets/*'] }),
    ...(keys !== null && { '.env': serializeEnv(keys) }),
    ...Object.fromEntries(manifests),
    ...files,
  }, 'devkit-keyed-brand-');
  if (git && origin === null) runOk('git', ['-C', root, 'init', '-q']);
  if (git && origin !== null) withOrigin(root, origin);

  const usual = {
    'secret list': { stdout: JSON.stringify(held.map((name) => ({ name }))) },
    // It reads the value it is sent, or a sender still writing would fail
    'secret set': { stdin: true },
  };
  // The first answer that fits is given, so the case's own stand ahead of the usual ones
  const { env: { PATH }, ran } = recordTools({ gh: { ...answers, ...usual, ...answers } });

  return {
    root,
    env: computer(PATH, company),
    dirOf: (name) => path.join(root, 'targets', name),
    gh: () => ran().map((command) => command.replace(/^gh /, '')),
  };
}

module.exports = { keyedBrand, SOURCE, MADE_KEYS, LIVE_PROJECT };
