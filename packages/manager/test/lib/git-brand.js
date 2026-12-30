/**
 * gitBrand(shape): a brand in a git repo of its own, for the suites whose cases commit there.
 * Loading this file gives the suite's process a home and a git config of its own, so git reads
 * nobody's name, signing key or hooks folder. The upkeep git starts by itself after a commit is
 * off, since it would change a repo while a case reads it.
 */
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { applyEnv, mkTmp, runOk, seeded, writeTree } = require('@omega.js/devkit/test');

const HOME = writeTree({ gitconfig: '[user]\n\tname = Fixture\n\temail = fixture@example.com\n[maintenance]\n\tauto = false\n' }, 'omega-git-brand-home-');
applyEnv({ HOME, XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: path.join(HOME, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file' });

/** Write the brand's manifests: omega linked to the checkout beside it, or at a registry version. */
function writeManifests(root, { linked }) {
  const web = (spec) => ({ '@omega.js/web': linked ? spec : '1.0.0' });
  const manifests = {
    '.': { name: 'fixture-brand', version: '0.0.1', private: true, workspaces: ['targets/*'], devDependencies: web('file:../packages/web') },
    'targets/web': { name: 'fixture-web', version: '0.0.1', private: true, dependencies: web('file:../../../packages/web') },
    'targets/backend': { name: 'fixture-backend', version: '0.0.1', private: true },
  };
  for (const [folder, manifest] of Object.entries(manifests)) jetpack.write(path.join(root, folder, 'package.json'), manifest);
}

/** The folders of a brand and of its repo, in a case's folder. */
function placesIn(base, { nested }) {
  const root = path.join(base, 'brand');
  return { root, repo: nested ? base : root };
}

const gitIn = (root) => (...args) => runOk('git', args, { cwd: root }).trim();

// Built once for each shape, and copied into a case's folder: the repo is the same one each time
const copyBrand = seeded((base, shape) => {
  const { root, repo } = placesIn(base, shape);
  const files = {
    'packages/web/package.json': { name: '@omega.js/web', version: '1.0.0' },
    'brand/.gitignore': 'node_modules/\n.omega/\nlogs/\n',
    'brand/config/omega.json5': {
      brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
      ...shape.config,
      targets: { web: { type: 'web' }, backend: { type: 'backend' } },
    },
    ...(shape.settings && { 'brand/.workkit/settings.json': shape.settings }),
  };
  for (const [file, contents] of Object.entries(files)) jetpack.write(path.join(base, file), contents);
  writeManifests(root, shape);

  const git = gitIn(root);
  runOk('git', ['init', '-q', '-b', 'main', '--template='], { cwd: repo });
  if (!shape.committed) return;
  git('add', '-A', ':/');
  git('commit', '-qm', 'the brand');
});

/**
 * A brand of one website and a backend, committed whole.
 * @param {object} [shape]
 * @param {boolean} [shape.linked] - Whether omega is linked to a checkout beside the brand, or a registry version
 * @param {object|string|null} [shape.settings] - What its workkit settings file holds; null or left out, it has none
 * @param {object} [shape.config] - Its config's own keys beside who it is and its targets
 * @param {boolean} [shape.nested] - Whether it sits in a repo around it
 * @param {boolean} [shape.committed] - Whether its repo has a commit yet
 * @returns {{ base: string, root: string, repo: string, git: function(...string): string }} The case's folder, the brand in it,
 *   the repo the brand is in, and git run at the brand's root
 */
function gitBrand({ linked = false, settings, config = {}, nested = false, committed = true } = {}) {
  const base = mkTmp('omega-git-brand-');
  copyBrand(base, { linked, settings, config, nested, committed });

  const { root, repo } = placesIn(base, { nested });
  return { base, root, repo, git: gitIn(root) };
}

module.exports = { gitBrand, writeManifests };
