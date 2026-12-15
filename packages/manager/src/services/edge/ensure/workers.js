/**
 * Ensure Workers + routes match `edge.providers.cloudflare.workers`
 * [{ name, route, script, env, secrets }]. script resolves in the brand's
 * workers/ first, then the company tree's, then this service's; secrets
 * names brand .env keys; route supports `{ domain }` templating. Every worker
 * also gets a FUNCTIONS_REGION plain_text binding, config's Cloud Functions region.
 *
 * A missing script or secret throws before any request. Every upload tags the
 * worker `omega:<brand.id>`; a worker config does not name is removed only when
 * that is its one `omega:` tag, and a route only when it points at a worker
 * config names or one removed this run.
 */
const { join } = require('node:path');
const { FUNCTIONS_REGION } = require('@omega.js/config');
const chalk = require('chalk').default;
const jetpack = require('fs-jetpack');
const { resolveCompany } = require('@omega.js/config');
const { templateObject } = require('../../../config.js');
const { cacheRead } = require('../lib/read-cache.js');
const { accountId: resolveAccountId } = require('../lib/account-id.js');
const { getZoneId, zoneGate } = require('../lib/ruleset-helper.js');
const { printLeftAlone } = require('../../../lib/left-alone.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

// The mark a worker carries for each brand that uploaded it
const brandTag = (brandId) => `omega:${brandId}`;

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

  // === DIFF config presence first — reads are pointless without any config ===
  const workersConfig = brandConfig?.edge?.providers?.cloudflare?.workers;
  if (!workersConfig || workersConfig.length === 0) {
    console.log(`      ${chalk.dim('⊘ No workers configured')}`);
    return;
  }

  // Scripts and secrets are local inputs: a missing one fails before any request
  const { env = process.env } = options;
  const resolved = new Map(workersConfig.map((workerConfig) => [workerConfig, {
    script: resolveScript(brandRoot, workerConfig.script, { env }),
    secrets: resolveSecrets(workerConfig, { env }),
  }]));

  // === READ ===
  const accountId = await resolveAccountId(context);
  const workersResponse = await api.makeRequest(`/accounts/${accountId}/workers/scripts`);
  const existingWorkers = workersResponse.result || [];
  const routesResponse = await api.makeRequest(`/zones/${zoneId}/workers/routes`);
  const existingRoutes = routesResponse.result || [];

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

  // Stale: a worker config does not name that only this brand tagged, and a
  // route config does not name that points at a worker config names or removes
  const configRoutePatterns = new Set(workersConfig.map((w) => templateObject(w.route, { domain })));
  const configWorkerNames = new Set(workersConfig.map((w) => w.name));

  const unnamedWorkers = existingWorkers.filter((w) => !configWorkerNames.has(w.id));
  const workersToDelete = unnamedWorkers.filter((w) => ownedBy(w, tag));
  const routeOwners = new Set([...configWorkerNames, ...workersToDelete.map((w) => w.id)]);
  const unnamedRoutes = existingRoutes.filter((r) => !configRoutePatterns.has(r.pattern));
  const routesToDelete = unnamedRoutes.filter((r) => routeOwners.has(r.script));

  for (const route of routesToDelete) {
    console.log(`      ${chalk.dim('·')} remove route ${chalk.cyan(route.pattern)}`);
  }
  for (const worker of workersToDelete) {
    console.log(`      ${chalk.dim('·')} remove worker ${chalk.cyan(worker.id)}`);
  }
  printLeftAlone([
    ...unnamedWorkers.filter((w) => !workersToDelete.includes(w)).map((w) => `worker ${w.id}`),
    ...unnamedRoutes.filter((r) => !routesToDelete.includes(r)).map((r) => `route ${r.pattern}`),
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
      console.log(`      ${chalk.green('✓')} Removed route: ${chalk.cyan(route.pattern)}`);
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
      console.log(`      ${chalk.green('✓')} Removed worker: ${chalk.cyan(worker.id)}`);
    } catch (error) {
      console.error(`      ${chalk.red('✗')} Failed to remove worker ${chalk.cyan(worker.id)}${chalk.dim(`: ${error.message}`)}`);
      output.errors.push({ worker: worker.id, error: error.message });
    }
  }

  return {
    status: output.errors.length > 0 ? 'warned' : 'success',
    ...(output.errors.length > 0 ? { reason: `${output.errors.length} worker(s) failed: ${output.errors.map((e) => e.worker).join(', ')}` } : {}),
    output: { workers: output },
  };
};
