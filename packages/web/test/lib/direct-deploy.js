/**
 * A real `omega deploy --direct` for one case: the verb in a process of its own over
 * a staged target, with real git. The website repo is a bare one in the target's
 * folder, which git is told to use for every github.com address, and it may speak no
 * protocol but `file`. The build, `gh` and GitHub's API are stand-ins, so nothing
 * leaves this machine.
 */
const fs = require('node:fs');
const path = require('node:path');
const { start, runOk, verbEnv, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { webTarget, CLI_RUN } = require('./web-target.js');

const REPO = 'remote/Fixture-Org/fixture-web.git';

const CONFIG = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
  repo: { provider: 'github', owner: 'Fixture-Org' },
  targets: { web: { type: 'web' } },
}`;

const BUILD = '#!/bin/sh\nmkdir -p dist && cp -R site/. dist/\n';
const GH = '#!/bin/sh\n: > "$TARGET/gh-ran"\nexit 1\n';

// Loaded ahead of the verb: GitHub's API as it answers for a website repo no deploy has pushed to
const NO_BRANCH_YET = `globalThis.fetch = async (url) => {
  if (!String(url).includes('api.github.com/repos/Fixture-Org/fixture-web/git/ref/heads/gh-pages')) throw new Error('the deploy asked for ' + url);
  return Response.json({ message: 'Not Found' }, { status: 404 });
};
`;

/**
 * Stage a target whose build writes <site>, ready to deploy.
 * @param {object} site - The `{ relativePath: content }` files the build puts in `dist/`
 * @param {object} [options]
 * @param {object} [options.files] - More files of the target; one opening on `#!` is made a program, and git runs those under `hooks/`
 * @param {object} [options.env] - More of the verb's env, which names the target's folder as `TARGET`
 * @returns {{at: function(string): string, begin: function(): object, pushed: function(): string, records: function(): object}} A path in the
 *   target, the verb started as `start` answers it, the branches the website repo has, and the target's deploy records
 */
function directDeploy(site, { files = {}, env = {} } = {}) {
  const staged = {
    'config/omega.json5': CONFIG,
    'node_modules/.bin/omega': BUILD,
    'bin/gh': GH,
    'github-api.js': NO_BRANCH_YET,
    ...Object.fromEntries(Object.entries(site).map(([name, content]) => [`site/${name}`, content])),
    ...files,
  };
  const dir = webTarget(staged, 'omega-direct-deploy-');
  const at = (name) => path.join(dir, name);
  for (const [name, content] of Object.entries(staged)) {
    if (content.startsWith('#!')) fs.chmodSync(at(name), 0o755);
  }
  runOk('git', ['init', '-q', '--bare', at(REPO)]);
  fs.writeFileSync(at('gitconfig'), `[user]\n\tname = Fixture\n\temail = fixture@example.com\n[core]\n\thooksPath = ${at('hooks')}\n[url "${at('remote')}/"]\n\tinsteadOf = https://github.com/\n`);

  const childEnv = verbEnv({
    OMEGA_SKIP_FRESHNESS: '1', GH_TOKEN: 'fixture', TARGET: dir,
    GIT_CONFIG_GLOBAL: at('gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    PATH: `${at('bin')}${path.delimiter}${process.env.PATH}`,
    ...env,
  }, (key) => key.startsWith('GIT_'));
  const state = at('.omega/state.json');

  return {
    at,
    begin: () => start(process.execPath, ['--require', at('github-api.js'), CLI_RUN, 'deploy', '--direct'], { cwd: dir, env: childEnv, detached: true, timeout: SPAWN_TIMEOUT * 2 }),
    pushed: () => runOk('git', ['branch', '--list', '--format=%(refname:short)'], { cwd: at(REPO) }).trim(),
    records: () => (fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')).deploy || {} : {}),
  };
}

module.exports = { directDeploy };
