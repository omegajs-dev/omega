/**
 * Ensure Workers + routes match `edge.providers.cloudflare.workers`
 * [{ name, route, script, env, secrets }]. script resolves in the brand's
 * workers/ first, then the company tree's, then this service's; secrets
 * names brand .env keys; route supports `{ domain }` templating. Every worker
 * also gets a FUNCTIONS_REGION plain_text binding, config's Cloud Functions region.
 *
 * A missing script or secret throws before any request. Every upload tags the
 * worker `omega:<brand.id>`; a worker config does not name is removed only when
 * that is its one `omega:` tag. Routes are the zone's whole list: every route
 * config does not name is removed, and an empty list removes them all.
 */
const { join } = require('node:path');
const { FUNCTIONS_REGION } = require('@omega.js/config');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { resolveCompany } = require('@omega.js/config');
const { templateObject } = require('../../../config.js');
const { cacheRead } = require('../lib/read-cache.js');
const { accountId: resolveAccountId } = require('../lib/account-id.js');
const { getZoneId, zoneGate, refuseTwice } = require('../lib/ruleset-helper.js');
const { isForbidden } = require('../lib/cloudflare-api.js');
const { printRemoved } = require('../../../lib/removed.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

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

function resolveScript(brandRoot, script, { env }) {
  const brandPath = join(brandRoot, 'workers', script);
  const companyPath = resolveCompany(brandRoot, undefined, { env }).file(join('workers', script));
  const frameworkPath = join(__dirname, '..', 'workers', script);
  const found = [brandPath, companyPath, frameworkPath].find((p) => p && jetpack.exists(p) === 'file');
  if (!found) {
    throw new Error(`Worker script not found: ${script} (looked in ${brandPath}, the company tree, and ${frameworkPath})`);
  }
  return jetpack.read(found);
}

// Values come from the manage run's environment, the brand .env cascade
function resolveSecrets(workerConfig, { env }) {
  return Object.fromEntries((workerConfig.secrets || []).map((name) => {
    const value = env[name];
    if (!value) {
      throw new Error(`Worker ${workerConfig.name}: secret ${name} is not set in the brand .env`);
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
  const { cloudflareApi: api, brandRoot, brandConfig, domain, options = {} } = context;
  const zoneId = getZoneId(context);
  const gated = zoneGate(context, 'workers');
  if (gated) return gated;

  const workersConfig = brandConfig?.edge?.providers?.cloudflare?.workers ?? [];

  // Names, routes, scripts and secrets are local inputs: a bad one fails before any request
  refuseTwice(workersConfig.map((w) => w.name), 'worker', 'name');
  refuseTwice(workersConfig.map((w) => templateObject(w.route, { domain })), 'route', 'pattern');
  const { env = process.env } = options;
  const resolved = new Map(workersConfig.map((workerConfig) => [workerConfig, {
    script: resolveScript(brandRoot, workerConfig.script, { env }),
    secrets: resolveSecrets(workerConfig, { env }),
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

  // === DIFF ===
  const workersToCreate = [];
  const workersToUpdate = [];
  const routesToCreate = [];
  const routesToUpdate = [];

  const tag = brandTag(brandConfig.brand.id);

  for (const workerConfig of workersConfig) {
    const route = templateObject(workerConfig.route, { domain });
    const { script, secrets } = resolved.get(workerConfig);
    const existingWorker = existingWorkers.find((w) => w.id === workerConfig.name);
    const tags = [...new Set([...(existingWorker?.tags || []), tag])];
    const worker = { name: workerConfig.name, script, env: { FUNCTIONS_REGION, ...workerConfig.env }, secrets, tags };

    if (existingWorker) {
      workersToUpdate.push(worker);
    } else {
      console.log(`      ${chalk.dim('·')} create worker ${chalk.cyan(workerConfig.name)}`);
      workersToCreate.push(worker);
    }

    const existingRoute = existingRoutes.find((r) => r.pattern === route);
    if (existingRoute) {
      if (existingRoute.script !== workerConfig.name) {
        console.log(`      ${chalk.dim('·')} update route ${chalk.cyan(route)} -> ${chalk.cyan(workerConfig.name)}`);
        routesToUpdate.push({ id: existingRoute.id, pattern: route, script: workerConfig.name });
      }
    } else {
      console.log(`      ${chalk.dim('·')} create route ${chalk.cyan(route)} -> ${chalk.cyan(workerConfig.name)}`);
      routesToCreate.push({ pattern: route, script: workerConfig.name });
    }
  }

  // Stale: every route config does not name, and a worker config does not
  // name that only this brand tagged
  const configRoutePatterns = new Set(workersConfig.map((w) => templateObject(w.route, { domain })));
  const configWorkerNames = new Set(workersConfig.map((w) => w.name));

  const routesToDelete = existingRoutes.filter((r) => !configRoutePatterns.has(r.pattern));
  const workersToDelete = existingWorkers.filter((w) => !configWorkerNames.has(w.id) && ownedBy(w, tag));

  printRemoved([
    ...routesToDelete.map((r) => `route ${r.pattern}`),
    ...workersToDelete.map((w) => `worker ${w.id}`),
  ]);

  if (workersToCreate.length === 0 && workersToUpdate.length === 0
    && routesToCreate.length === 0 && routesToUpdate.length === 0
    && routesToDelete.length === 0 && workersToDelete.length === 0) {
    console.log(`      ${chalk.dim('⊘ No changes needed')}`);
    return;
  }

  if (options.dryRun) {
    dryRunPlan('write the worker + routes');
    return {
      status: 'success',
      output: {
        workers: {
          planned: {
            createWorkers: workersToCreate.length,
            updateWorkers: workersToUpdate.length,
            createRoutes: routesToCreate.length,
            updateRoutes: routesToUpdate.length,
            deleteRoutes: routesToDelete.length,
            deleteWorkers: workersToDelete.length,
          },
        },
      },
    };
  }

  // === WRITE ===
  const output = {
    workersCreated: [], workersUpdated: [], routesCreated: [], routesUpdated: [],
    routesDeleted: [], workersDeleted: [], errors: [],
  };

  for (const worker of [...workersToCreate, ...workersToUpdate]) {
    const isCreate = workersToCreate.includes(worker);
    try {
      await api.makeRequest(`/accounts/${accountId}/workers/scripts/${worker.name}`, {
        method: 'PUT',
        body: buildScriptFormData(worker.script, worker.env, worker.secrets, worker.tags),
      });
      (isCreate ? output.workersCreated : output.workersUpdated).push(worker.name);
      console.log(`      ${chalk.green('✓')} ${isCreate ? 'Created' : 'Updated'} worker: ${chalk.cyan(worker.name)}`);
    } catch (error) {
      console.error(`      ${chalk.red('✗')} Failed to ${isCreate ? 'create' : 'update'} worker ${chalk.cyan(worker.name)}${chalk.dim(`: ${error.message}`)}`);
      output.errors.push({ worker: worker.name, error: error.message });
    }
  }

  for (const route of routesToCreate) {
    try {
      await api.makeRequest(`/zones/${zoneId}/workers/routes`, {
        method: 'POST',
        body: JSON.stringify({ pattern: route.pattern, script: route.script }),
      });
      output.routesCreated.push(route.pattern);
      console.log(`      ${chalk.green('✓')} Created route: ${chalk.cyan(route.pattern)} -> ${chalk.cyan(route.script)}`);
    } catch (error) {
      console.error(`      ${chalk.red('✗')} Failed to create route ${chalk.cyan(route.pattern)}${chalk.dim(`: ${error.message}`)}`);
      output.errors.push({ route: route.pattern, error: error.message });
    }
  }

  for (const route of routesToUpdate) {
    try {
      await api.makeRequest(`/zones/${zoneId}/workers/routes/${route.id}`, {
        method: 'PUT',
        body: JSON.stringify({ pattern: route.pattern, script: route.script }),
      });
      output.routesUpdated.push(route.pattern);
      console.log(`      ${chalk.green('✓')} Updated route: ${chalk.cyan(route.pattern)} -> ${chalk.cyan(route.script)}`);
    } catch (error) {
      console.error(`      ${chalk.red('✗')} Failed to update route ${chalk.cyan(route.pattern)}${chalk.dim(`: ${error.message}`)}`);
      output.errors.push({ route: route.pattern, error: error.message });
    }
  }

  // Delete stale routes (before workers — routes reference worker scripts)
  for (const route of routesToDelete) {
    try {
      await api.makeRequest(`/zones/${zoneId}/workers/routes/${route.id}`, { method: 'DELETE' });
      output.routesDeleted.push(route.pattern);
    } catch (error) {
      console.error(`      ${chalk.red('✗')} Failed to remove route ${chalk.cyan(route.pattern)}${chalk.dim(`: ${error.message}`)}`);
      output.errors.push({ route: route.pattern, error: error.message });
    }
  }

  // Delete stale workers
  for (const worker of workersToDelete) {
    try {
      await api.makeRequest(`/accounts/${accountId}/workers/scripts/${worker.id}`, { method: 'DELETE' });
      output.workersDeleted.push(worker.id);
    } catch (error) {
      console.error(`      ${chalk.red('✗')} Failed to remove worker ${chalk.cyan(worker.id)}${chalk.dim(`: ${error.message}`)}`);
      output.errors.push({ worker: worker.id, error: error.message });
    }
  }

  return {
    status: output.errors.length > 0 ? 'warned' : 'success',
    ...(output.errors.length > 0 ? { reason: `${output.errors.length} worker(s) failed: ${output.errors.map((e) => e.worker || e.route).join(', ')}` } : {}),
    output: { workers: output },
  };
};
