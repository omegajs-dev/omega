/**
 * What the suites of the brand check share: a repo, a commit in it, and the few files of omega
 * whose values the check compares at two commits. Loading this file gives the suite's process a
 * home and a git config of its own, so git reads nobody's name, signing key, hooks or ignore
 * list, and speaks English.
 */
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { applyEnv, runOk, writeTree } = require('@omega.js/devkit/test');

const HOME = writeTree({ gitconfig: '[user]\n\tname = Brand Check\n\temail = brand-check@example.com\n' }, 'omega-brand-check-home-');
applyEnv({ HOME, XDG_CONFIG_HOME: undefined, GIT_CONFIG_GLOBAL: path.join(HOME, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' });

// One field of the account, as omega's schema declares it
const FIELD = { type: 'string', default: null, nullable: true };

/** Run git in a folder and answer what it printed. */
const git = (cwd, ...args) => runOk('git', args, { cwd }).trim();

/**
 * Write files into a repo and commit the whole folder.
 * @param {string} repo - The repo's folder.
 * @param {Object<string, string|object|null>} files - By path; null takes the file away.
 * @param {string} [subject] - The commit's first line.
 * @returns {string} The commit.
 */
function commitIn(repo, files, subject = 'change') {
  for (const [file, contents] of Object.entries(files)) {
    if (contents === null) jetpack.remove(path.join(repo, file));
    else jetpack.write(path.join(repo, file), contents);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', subject, '--allow-empty');
  return git(repo, 'rev-parse', 'HEAD');
}

/**
 * Make a folder a repo of its own with one commit.
 * @param {string} folder - Made when it is not there; what it holds already is committed too.
 * @param {Object<string, string|object>} files
 * @returns {string} The commit.
 */
function newRepo(folder, files) {
  fs.mkdirSync(folder, { recursive: true });
  git(folder, 'init', '-q', '-b', 'main');
  return commitIn(folder, files);
}

/**
 * The three packages of omega that hold a config's defaults, the commands and the account's
 * fields, each behind the same files and exports as the real one.
 * @param {object} [values]
 * @param {Object<string, object>} [values.defaults] - By kind of target; `shared` reaches each kind.
 * @param {string[]} [values.commands] - The names of the verb table.
 * @param {object} [values.fields] - The account's schema.
 * @returns {Object<string, string|object>} For commitIn().
 */
function omegaValues({ defaults = {}, commands = ['build'], fields = { auth: { uid: FIELD } } } = {}) {
  const manifest = (name) => ({ name: `@omega.js/${name}`, version: '1.2.3', main: './src/index.js' });
  return {
    'packages/config/package.json': manifest('config'),
    'packages/config/src/index.js': "module.exports = require('./defaults.js');\n",
    'packages/config/src/defaults.js': [
      `const DEFAULTS = ${JSON.stringify(defaults)};`,
      'const schemaDefaults = (type) => structuredClone({ ...DEFAULTS.shared, ...DEFAULTS[type] });',
      'module.exports = { schemaDefaults };\n',
    ].join('\n'),
    'packages/devkit/package.json': manifest('devkit'),
    'packages/devkit/src/verbs.js': `module.exports = { VERBS: ${JSON.stringify(commands.map((name) => ({ name, aliases: [] })))} };\n`,
    'packages/account/package.json': manifest('account'),
    'packages/account/src/index.js': "module.exports = { USER_SCHEMA: require('./schema.js') };\n",
    'packages/account/src/schema.js': `module.exports = ${JSON.stringify(fields)};\n`,
  };
}

module.exports = { FIELD, git, commitIn, newRepo, omegaValues };
