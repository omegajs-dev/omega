/**
 * Ensure Workers + routes match `edge.providers.cloudflare.workers`
 * [{ name, route, script, env, secrets }]. script resolves at the strongest
 * level holding `workers/<script>`: brand, company, then this service; secrets
 * names keys of the `.env` chain; route supports `{ domain }` templating. Every worker
 * also gets a FUNCTIONS_REGION plain_text binding, config's Cloud Functions region.
 *
 * A missing script or secret throws before any request. Every upload tags the
 * worker `omega:<brand.id>`; a worker config does not name is removed only when
 * that is its one `omega:` tag. Routes are the zone's whole list: every route
 * config does not name is removed, and an empty list removes them all.
 */
const { join } = require('node:path');
const { FUNCTIONS_REGION, levelFile } = require('@omega.js/config');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { templateObject } = require('../../../config.js');
const { change } = require('../../../lib/change.js');
const { envHome } = require('../../../lib/env-secret.js');
const { cacheRead } = require('../lib/read-cache.js');
const { accountId: resolveAccountId } = require('../lib/account-id.js');
const { getZoneId, hasZone, refuseTwice } = require('../lib/ruleset-helper.js');
const { isForbidden } = require('../lib/cloudflare-api.js');
const { printRemoved } = require('../../../lib/removed.js');

const SCRIPTS_READ_DENIED = 'CLOUDFLARE_TOKEN lacks the "Workers Scripts Read" permission (account level), so the workers step cannot read the account\'s workers: add it to the token';
const ROUTES_READ_DENIED = 'CLOUDFLARE_TOKEN lacks the "Workers Routes Read" permission (zone level), so the workers step cannot read the zone\'s routes: add it to the token';

// The mark a worker carries for each brand that uploaded it
const brandTag = (brandId) => `omega:${brandId}`;

// A list read whose 403 fails the step naming the permission the token lacks
async function readList(api, endpoint, deniedMessage) {
  try {
    const response = await api.makeRequest(endpoint);
    return response.result || [];
  } catch (error) {
    if (!isForbidden(error)) throw error;
    throw new Error(deniedMessage);
  }
}

// Removable only when this brand's tag is the one omega tag it carries
function ownedBy(worker, tag) {
  const omegaTags = (worker.tags || []).filter((t) => t.startsWith('omega:'));
  return omegaTags.length === 1 && omegaTags[0] === tag;
}

function resolveScript(brandRoot, script, { companyRoot, env }) {
  const frameworkRoot = join(__dirname, '..');
  const found = levelFile(join('workers', script), { brandRoot, companyRoot, frameworkRoot, env });
  if (!found) {
    throw new Error(`Worker script not found: ${script} (looked in ${join(brandRoot, 'workers', script)}, the company tree, and ${join(frameworkRoot, 'workers', script)})`);
  }
  return jetpack.read(found.path);
}

// Values come from the manage run's environment, the `.env` chain
function resolveSecrets(workerConfig, { env, ...folders }) {
  return Object.fromEntries((workerConfig.secrets || []).map((name) => {
    const value = env[name];
    if (!value) {
      throw new Error(`Worker ${workerConfig.name}: secret ${name} is not set in ${envHome(folders, name).place}`);
    }
    return [name, value];
  }));
}

function buildScriptFormData(scriptContent, env, secrets, tags) {
  const formData = new FormData();
  formData.append('metadata', JSON.stringify({
    main_module: 'index.js',
    tags,
    bindings: [
      ...Object.entries(env || {}).map(([key, value]) => ({
        type: 'plain_text', name: key, text: value,
      })),
      ...Object.entries(secrets).map(([key, value]) => ({
        type: 'secret_text', name: key, text: value,
      })),
    ],
  }));
  formData.append('index.js', new Blob([scriptContent], { type: 'application/javascript+module' }), 'index.js');
  return formData;
}

module.exports = async function ensureWorkers(context) {
  if (!hasZone(context)) return;

  const { cloudflareApi: api, brandRoot, companyRoot, brandConfig, domain, options = {} } = context;
  const zoneId = getZoneId(context);

  const workersConfig = brandConfig?.edge?.providers?.cloudflare?.workers ?? [];

  // Names, routes, scripts and secrets are local inputs: a bad one fails before any request
  refuseTwice(workersConfig.map((w) => w.name), 'worker', 'name');
  refuseTwice(workersConfig.map((w) => templateObject(w.route, { domain })), 'route', 'pattern');
  const { env = process.env } = options;
  const resolved = new Map(workersConfig.map((workerConfig) => [workerConfig, {
    script: resolveScript(brandRoot, workerConfig.script, { companyRoot, env }),
    secrets: resolveSecrets(workerConfig, { brandRoot, companyRoot, env }),
  }]));

  // === READ ===
  const accountId = await resolveAccountId(context);
  const existingWorkers = await readList(api, `/accounts/${accountId}/workers/scripts`, SCRIPTS_READ_DENIED);
  const existingRoutes = await readList(api, `/zones/${zoneId}/workers/routes`, ROUTES_READ_DENIED);

  console.log(`      ${chalk.green('✓')} Read ${chalk.dim(`(${existingWorkers.length} items)`)}`);
  cacheRead(brandRoot, 'workers', {
    count: existingWorkers.length,
    workers: existingWorkers,
    routes: existingRoutes,
    accountId,
  });

  // === COMPARE ===
  const tag = brandTag(brandConfig.brand.id);

  const wanted = workersConfig.map((workerConfig) => {
    const pattern = templateObject(workerConfig.route, { domain });
    const existingWorker = existingWorkers.find((w) => w.id === workerConfig.name);
    return {
      name: workerConfig.name,
      pattern,
      isNew: !existingWorker,
      env: { FUNCTIONS_REGION, ...workerConfig.env },
      tags: [...new Set([...(existingWorker?.tags || []), tag])],
      route: existingRoutes.find((r) => r.pattern === pattern),
      ...resolved.get(workerConfig),
    };
  });

  // Stale: every route config does not name, and a worker config does not
  // name that only this brand tagged
  const routesToDelete = existingRoutes.filter((r) => !wanted.some(({ pattern }) => pattern === r.pattern));
  const workersToDelete = existingWorkers.filter((w) => !wanted.some(({ name }) => name === w.id) && ownedBy(w, tag));

  printRemoved([
    ...routesToDelete.map((r) => `route ${r.pattern}`),
    ...workersToDelete.map((w) => `worker ${w.id}`),
  ]);

  if (wanted.length === 0 && routesToDelete.length === 0 && workersToDelete.length === 0) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  // === CHANGE === a dry run plans what builds on a change as if the change was made
  const live = new Map(existingRoutes.map((r) => [r.id, r]));
  const unrouted = new Set();
  for (const { name, pattern, isNew, script, env: bindings, secrets, tags, route } of wanted) {
    const uploaded = await change(context, {
      what: `${isNew ? 'create' : 'update'} worker ${name}`,
      write: () => api.makeRequest(`/accounts/${accountId}/workers/scripts/${name}`, {
        method: 'PUT',
        body: buildScriptFormData(script, bindings, secrets, tags),
      }),
    });

    if (route?.script === name) continue;

    // No route can point at a worker the account does not hold
    if (isNew && !uploaded && !options.dryRun) {
      console.log(`      ${chalk.dim(`⊘ Route ${pattern} waits for worker ${name}`)}`);
      unrouted.add(name);
      continue;
    }

    const routed = await change(context, {
      what: `${route ? 'update' : 'create'} route ${pattern} -> ${name}`,
      write: () => (route
        ? api.makeRequest(`/zones/${zoneId}/workers/routes/${route.id}`, {
          method: 'PUT',
          body: JSON.stringify({ pattern, script: name }),
        })
        : api.makeRequest(`/zones/${zoneId}/workers/routes`, {
          method: 'POST',
          body: JSON.stringify({ pattern, script: name }),
        })),
    });
    if (!routed && !options.dryRun) unrouted.add(name);
    else if (route) live.delete(route.id);
  }

  // An old pattern goes only when the new one was made: the one of its own worker, and any
  // new one when its worker is leaving config, since that worker may have a new name
  const holds = (route) => unrouted.has(route.script)
    || (unrouted.size > 0 && !wanted.some(({ name }) => name === route.script));

  for (const route of routesToDelete) {
    if (holds(route)) {
      console.log(`      ${chalk.dim(`⊘ Route ${route.pattern} stays until its new route is made`)}`);
      continue;
    }
    const removed = await change(context, {
      what: `remove route ${route.pattern}`,
      write: () => api.makeRequest(`/zones/${zoneId}/workers/routes/${route.id}`, { method: 'DELETE' }),
    });
    if (removed || options.dryRun) live.delete(route.id);
  }

  // A worker goes only when no route of the zone names it: such a route would answer with nothing
  for (const worker of workersToDelete) {
    const route = [...live.values()].find((r) => r.script === worker.id);
    if (route) {
      console.log(`      ${chalk.dim(`⊘ Worker ${worker.id} stays while route ${route.pattern} names it`)}`);
      continue;
    }
    await change(context, {
      what: `remove worker ${worker.id}`,
      write: () => api.makeRequest(`/accounts/${accountId}/workers/scripts/${worker.id}`, { method: 'DELETE' }),
    });
  }
};
