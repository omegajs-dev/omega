/**
 * startRegistry(packages): a real npm registry on a loopback port, with the
 * packages a suite lists, and the env that sets npm to it. It answers the two
 * reads npm and devkit make: a package's whole document and its tarball;
 * anything else is a 404.
 * npmEnv(registry, npmrc): the env of an npm that reads that registry and nothing
 * of the machine's. NO_REGISTRY: the setting of an npm with no registry to reach.
 * writeLock(root, registry, places): a project's lock.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { mkTmp } = require('workkit-core/test');
const { plainNpmPath } = require('./recorded-tools.js');
const { ownEnv } = require('./with-env.js');
const { writeTree } = require('./write-tree.js');

/** What an env holds where npm has no registry to reach: a port `fetch` itself refuses, so nothing is ever asked. */
const NO_REGISTRY = Object.freeze({ npm_config_registry: 'http://127.0.0.1:1/' });

/**
 * @param {Object<string, object>} packages - Package name to what the registry holds of it: `latest`, `versions`,
 *   and any of `time` (version to ISO date), `manifest` (more fields of each version's manifest) and `tarball` (a Buffer)
 * @returns {Promise<{url: string, env: object, requests: string[], lockEntry: function(string, string): object, close: function}>}
 *   `requests`, the paths asked for so far; `lockEntry(name, version)`, what npm's lock holds of a package with a
 *   tarball; `close()`, awaited once the suite is done with it
 */
async function startRegistry(packages) {
  const requests = [];
  const origin = () => `http://127.0.0.1:${server.address().port}`;

  const distOf = (name, version) => {
    const { tarball } = packages[name];
    return tarball && {
      tarball: `${origin()}/${name}/-/${version}.tgz`,
      integrity: `sha512-${crypto.createHash('sha512').update(tarball).digest('base64')}`,
    };
  };
  const manifestOf = (name, version) => {
    const dist = distOf(name, version);
    return { name, version, ...packages[name].manifest, ...(dist && { dist }) };
  };

  const server = http.createServer((request, response) => {
    requests.push(request.url);
    // npm encodes the slash of a scoped name and keeps its `@`
    const [, name, rest] = /^\/((?:@[^/]+\/)?[^/]+)(\/.*)?$/.exec(decodeURIComponent(request.url)) || [];
    const held = packages[name];
    const json = (status, body) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

    if (held && !rest) {
      return json(200, {
        name,
        'dist-tags': { latest: held.latest },
        versions: Object.fromEntries(held.versions.map((version) => [version, manifestOf(name, version)])),
        time: held.time,
      });
    }
    if (held?.tarball && rest.startsWith('/-/')) {
      return response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(held.tarball);
    }
    return json(404, { error: 'Not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    url: origin(),
    // npm writes its own setting with the trailing slash
    env: ownEnv({ npm_config_registry: `${origin()}/` }),
    requests,
    lockEntry: (name, version) => {
      const { tarball: resolved, integrity } = distOf(name, version);
      return { version, resolved, integrity, ...packages[name].manifest };
    },
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

/**
 * The env of an npm that reads <registry>, on a cache and a user file of its own, so
 * no setting of the machine's `~/.npmrc` reaches it, and on a PATH with no npu and no
 * Socket Firewall, so an install omega starts there is npm's own.
 * @param {{env: object}} [registry] - What `startRegistry` answered (default: none to reach, as NO_REGISTRY has it)
 * @param {string} [npmrc] - What the user file holds
 * @returns {object}
 */
const npmEnv = (registry = { env: ownEnv(NO_REGISTRY) }, npmrc = '') => ({
  ...registry.env,
  PATH: plainNpmPath(),
  npm_config_userconfig: path.join(writeTree({ '.npmrc': npmrc }, 'npm-user-'), '.npmrc'),
  npm_config_cache: mkTmp('npm-cache-'),
  npm_config_update_notifier: 'false',
});

/**
 * Write a project's `package-lock.json` as npm does: its own manifest and each of its targets' as they are
 * on disk, and the packages at their places. By hand, since a machine's npm may hold a wait no setting lifts.
 * @param {string} root - The project's folder
 * @param {object} registry - What `startRegistry` answered
 * @param {Object<string, string|object>} places - Each place in the lock (`node_modules/dep`) to the version there of the
 *   registry's package, or to its whole entry where it is a link
 */
function writeLock(root, registry, places) {
  const manifestIn = (dir) => {
    const { name, version, workspaces, dependencies, devDependencies } = JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
    return { name, version, workspaces, dependencies, devDependencies };
  };
  const project = manifestIn('');
  const targets = project.workspaces ? fs.readdirSync(path.join(root, 'targets')).map((name) => `targets/${name}`) : [];
  const members = targets.map((dir) => [dir, manifestIn(dir)]);
  const entries = [
    ['', project],
    ...members.flatMap(([dir, manifest]) => [[dir, manifest], [`node_modules/${manifest.name}`, { resolved: dir, link: true }]]),
    ...Object.entries(places).map(([place, held]) => [place, typeof held === 'string' ? registry.lockEntry(place.split('node_modules/').at(-1), held) : held]),
  ].sort(([one], [other]) => one.localeCompare(other, 'en'));
  const lock = { name: project.name, version: project.version, lockfileVersion: 3, requires: true, packages: Object.fromEntries(entries) };
  fs.writeFileSync(path.join(root, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
}

module.exports = { startRegistry, npmEnv, NO_REGISTRY, writeLock };
