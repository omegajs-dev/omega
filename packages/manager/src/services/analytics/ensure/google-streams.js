/**
 * Ensure one GA4 web data stream per enabled target, found by URI and
 * re-resolved from GA on every run. The measurement ID lands in config under the
 * target, the Measurement Protocol secret in the brand .env.
 *
 * GA's "User Data Collection Acknowledgement" gates secret creation and has no
 * API: a terminal run opens the settings page and waits until it lands, any
 * other warns with the URL. It is per property, so the first stream's prompt
 * clears the gate for the rest (docs/manager/analytics.md).
 */
const chalk = require('chalk').default;
const { targetEntries, targetUrl, apiAddress, defaultAddressReason } = require('@omega.js/config');
const { pressEnterToOpen } = require('@omega.js/devkit/prompt');
const { change } = require('../../../lib/change.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { writeEnvValue } = require('../../../lib/env-secret.js');
const { streamSecretEnvName } = require('../../../lib/analytics-secret.js');
const { finishWith } = require('../../../lib/run-gates.js');
const { writeWhenReady } = require('../../../lib/write-when-ready.js');

// target TYPE → stream URI subdomain (null = the target's own url; the
// backend's is its apiAddress) + display name. Subdomains for app targets are
// virtual: they exist only to give each target a distinct stream URI. Unlisted
// types default to the target's name.
const STREAM_TARGETS = {
  web: { displayName: 'Website', subdomain: null },
  backend: { displayName: 'Backend', subdomain: null },
  desktop: { displayName: 'Desktop App', subdomain: 'desktop' },
  extension: { displayName: 'Browser Extension', subdomain: 'extension' },
  mobile: { displayName: 'Mobile App', subdomain: 'mobile' },
};

const SECRET_NAME = 'Secret';
const MAX_SECRET_ATTEMPTS = 20;

// A secret lands in .env files and URLs, where a dash or an underscore breaks tooling
function isCleanSecret(secret) {
  return !secret.includes('-') && !secret.includes('_');
}

// GA's answer while its data terms are not accepted for the property
const isUnacknowledged = (error) => error.message.includes('User Data Collection Acknowledgement');

module.exports = async function ensureGoogleStreams(context) {
  const { analyticsApi: api, propertyId, brandConfig, options = {} } = context;

  // Config drift check: a propertyId pointing at a deleted/inaccessible
  // property should say so instead of erroring cryptically per stream
  const property = await api.getProperty(propertyId);
  if (!property) {
    console.log(`      ${chalk.yellow('⚠')} GA property ${chalk.cyan(propertyId)} not found (deleted, or the authed account has no access)`);
    return { status: 'warned', reason: `GA property ${propertyId} not found`, output: { streams: { error: `property ${propertyId} not found` } } };
  }

  const existing = await api.listDataStreams(propertyId);
  console.log(`      ${chalk.dim('→')} Property ${chalk.cyan(propertyId)}: ${existing.length} existing stream(s)`);

  const streams = {};

  // Every declared target, by NAME with its TYPE: the type picks the
  // stream's display name and its virtual subdomain, while a web target
  // measures on ITS OWN url, so a second web target named `community` gets
  // the community stream instead of a second root-domain one.
  for (const entry of targetEntries(brandConfig)) {
    const target = entry.name;

    const stream = await ensureStream(context, entry, existing);
    if (!stream) continue;

    const streamId = stream.name.split('/').pop();
    const measurementId = stream.webStreamData?.measurementId || null;
    streams[target] = { streamId, measurementId };

    // The resolved measurement id always wins: a hand-set stale value is
    // drift and gets patched (the monitoring service's DSN rule)
    if (measurementId && brandConfig.targets?.[target]?.analytics?.providers?.google?.id !== measurementId) {
      writeBrandConfig(context, { [`targets.${target}.analytics.providers.google.id`]: measurementId });
    }

    await ensureEnhancedMeasurement(context, target, streamId);
    const apiSecret = await ensureSecret(context, target, streamId);

    // The secret's home is the brand .env, written only on drift, so a
    // converged rerun leaves the file alone. Its key is the env schema's, by TYPE
    const { env = process.env } = options;
    const secretEnvName = streamSecretEnvName(entry.type);
    if (apiSecret && !options.dryRun && env[secretEnvName] !== apiSecret) {
      const place = writeEnvValue(context, secretEnvName, apiSecret);
      env[secretEnvName] = apiSecret;
      console.log(`      ${chalk.green('✓')} ${place} ← ${chalk.cyan(secretEnvName)}`);
    }
  }

  const output = { streams: { resolved: streams } };

  // A Firebase web app measures through its OWN measurementId: if this GA
  // property has no stream carrying it, Firebase is linked to a different
  // property (expected for shared projects, a real misconfig otherwise)
  const firebaseMeasurementId = brandConfig.cloud?.config?.measurementId;
  if (firebaseMeasurementId && brandConfig.cloud?.shared !== true) {
    const covered = existing.some((s) => s.webStreamData?.measurementId === firebaseMeasurementId)
      || Object.values(streams).some((s) => s.measurementId === firebaseMeasurementId);
    if (!covered) {
      console.log(`      ${chalk.yellow('⚠')} Firebase SDK measures via ${chalk.cyan(firebaseMeasurementId)}, but property ${chalk.cyan(propertyId)} has no stream with that ID`);
      console.log(`      ${chalk.dim('→')} Firebase is likely linked to a different GA property: unlink in Firebase Console and rerun`);
      return { status: 'warned', reason: 'the Firebase measurement ID has no stream on this property', output };
    }
  }

  return { output };
};

/**
 * One target's stream, made when no stream carries its URI, and named for the brand.
 *
 * @param {object} context - Handler context
 * @param {{ name: string, type: string }} entry - The target
 * @param {object[]} existing - The property's streams
 * @returns {Promise<object|null>} The stream, or null: the target has no url, or it was planned or refused
 */
async function ensureStream(context, entry, existing) {
  const { analyticsApi: api, propertyId, domain, brandConfig } = context;
  const { name: target, type } = entry;
  const url = targetUrl(brandConfig, target);

  // The analytics setup required brand.url, so only a default Pages host
  // leaves a target with no url
  if (!url) {
    console.log(chalk.dim(`      ⊘ ${target}: ${defaultAddressReason(brandConfig.brand.url)}`));
    return null;
  }

  const spec = STREAM_TARGETS[type] || { displayName: target, subdomain: target };
  const uri = type === 'backend'
    ? apiAddress(brandConfig.brand.url, brandConfig.cloud?.config?.projectId)
    : (spec.subdomain ? `https://${spec.subdomain}.${domain}` : url);
  const displayName = `${brandConfig.brand.name} - ${spec.displayName}`;

  const stream = existing.find((s) => s.type === 'WEB_DATA_STREAM' && s.webStreamData?.defaultUri === uri);

  if (!stream) {
    const made = await change(context, {
      what: `create the ${target} stream (${uri})`,
      write: () => api.createWebDataStream(propertyId, { defaultUri: uri, displayName }),
    });
    return made && made.answer;
  }

  console.log(`      ${chalk.green('✓')} ${chalk.cyan(target)}: found by URI`);
  if (stream.displayName !== displayName) {
    await change(context, {
      what: `rename the ${target} stream to "${displayName}"`,
      write: () => api.updateDataStream(propertyId, stream.name.split('/').pop(), { displayName }),
    });
  }
  return stream;
}

/** Bring the enhanced measurement of a stream in line with the keys the config names. */
async function ensureEnhancedMeasurement(context, target, streamId) {
  const { analyticsApi: api, propertyId, brandConfig } = context;
  const wanted = brandConfig.analytics?.providers?.google?.enhancedMeasurement || {};
  if (Object.keys(wanted).length === 0) return;

  const current = await api.getEnhancedMeasurementSettings(propertyId, streamId);
  const drifted = Object.keys(wanted).filter((key) => current?.[key] !== wanted[key]);
  if (drifted.length === 0) return;

  await change(context, {
    what: `set the enhanced measurement of the ${target} stream (${drifted.join(', ')})`,
    write: () => api.updateEnhancedMeasurementSettings(propertyId, streamId, wanted),
  });
}

/**
 * The Measurement Protocol secret of a stream, made when it has none that is clean.
 *
 * @param {object} context - Handler context
 * @param {string} target - The target's name, for the line
 * @param {string} streamId
 * @returns {Promise<string|null>} Its value, or null: planned, refused, or waiting for GA's data terms
 */
async function ensureSecret(context, target, streamId) {
  const { analyticsApi: api, propertyId, accountId, options = {} } = context;

  const secrets = await listSecrets(api, propertyId, streamId);
  const found = secrets.find((s) => s.displayName === SECRET_NAME);
  if (found && isCleanSecret(found.secretValue)) return found.secretValue;

  // No API for the acknowledgement: point at the stream settings page (the
  // account-scoped deep link needs accountId; fall back to the app)
  const settingsUrl = accountId
    ? `https://analytics.google.com/analytics/web/#/a${accountId}p${propertyId}/admin/streams/table/${streamId}`
    : 'https://analytics.google.com/analytics/web/';

  let unclean = found;
  const made = await change(context, {
    what: found
      ? `make the API secret of the ${target} stream again (it holds a dash or an underscore)`
      : `create the API secret of the ${target} stream`,
    write: () => writeWhenReady(async () => {
      if (unclean) {
        await api.deleteMeasurementProtocolSecret(propertyId, streamId, unclean.name.split('/').pop());
        unclean = null;
      }
      return createCleanSecret(api, propertyId, streamId);
    }, {
      options,
      waits: isUnacknowledged,
      message: 'Waiting for the acknowledgement',
      beforeWait: async () => {
        console.log(`      ${chalk.yellow('⚠')} Data collection acknowledgement required before secrets can be created`);
        await pressEnterToOpen(settingsUrl, 'the data-collection acknowledgement page', { env: options.env });
      },
    }),
    known: (error) => (isUnacknowledged(error)
      ? `Google's data terms are not accepted yet: acknowledge the data collection in the GA console, then ${finishWith('analytics')}`
      : undefined),
    help: `The stream's settings and its secrets: ${chalk.cyan(settingsUrl)}`,
  });

  return made && made.answer;
}

/** A stream's secrets. With the terms not accepted there is none to read, and making one is what waits for them. */
async function listSecrets(api, propertyId, streamId) {
  try {
    return await api.listMeasurementProtocolSecrets(propertyId, streamId);
  } catch (error) {
    if (isUnacknowledged(error)) return [];
    throw error;
  }
}

/** Make secrets until one is clean, each other one deleted again. */
async function createCleanSecret(api, propertyId, streamId) {
  for (let attempt = 1; attempt <= MAX_SECRET_ATTEMPTS; attempt++) {
    const created = await api.createMeasurementProtocolSecret(propertyId, streamId, SECRET_NAME);
    if (isCleanSecret(created.secretValue)) {
      return created.secretValue;
    }
    await api.deleteMeasurementProtocolSecret(propertyId, streamId, created.name.split('/').pop());
  }
  throw new Error(`GA gave ${MAX_SECRET_ATTEMPTS} secrets with a dash or an underscore in a row`);
}
