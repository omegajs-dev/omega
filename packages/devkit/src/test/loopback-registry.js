/**
 * startRegistry(packages): a real npm registry on a loopback port, with the
 * packages a suite lists, and the env that sets npm to it. It answers the three
 * reads npm and devkit make: a package's whole document, its latest manifest
 * and its tarball; anything else is a 404.
 */

const http = require('node:http');
const crypto = require('node:crypto');
const { ownEnv } = require('./with-env.js');

/**
 * @param {Object<string, object>} packages - Package name to what the registry holds of it: `latest`, `versions`,
 *   and any of `time` (version to ISO date), `manifest` (more fields of each version's manifest) and `tarball` (a Buffer)
 * @returns {Promise<{url: string, env: object, requests: string[], close: function}>} `requests`, the paths asked
 *   for so far; `close()`, awaited once the suite is done with it
 */
async function startRegistry(packages) {
  const requests = [];
  const origin = () => `http://127.0.0.1:${server.address().port}`;

  const manifestOf = (name, version) => {
    const { manifest, tarball } = packages[name];
    const dist = tarball && {
      tarball: `${origin()}/${name}/-/${version}.tgz`,
      integrity: `sha512-${crypto.createHash('sha512').update(tarball).digest('base64')}`,
    };
    return { name, version, ...manifest, ...(dist && { dist }) };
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
    if (held && rest === '/latest') return json(200, manifestOf(name, held.latest));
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
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

module.exports = { startRegistry };
