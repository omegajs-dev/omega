/**
 * Ensure each of the brand's apps has its identifier at Apple, with its capabilities.
 *
 * The brand's own comes first, where a desktop or mobile target signs with it: the one its
 * desktop target declares (`app.appId`), else the one made from the reverse-DNS prefix and
 * the brand id with hyphens as dots, e.g. com.itwcreativeworks.omega.playground. Only a brand
 * with neither is ASKED for the prefix. Its platforms derive from the enabled targets and
 * ride the returned state for the profiles handler. Then the listed apps
 * (`certificates.providers.apple.apps`), each one whatever Apple said of the ones before it.
 */
const chalk = require('chalk').default;
const { appleApps, applePlatforms, brandBundleId, composeBundleId } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { catchAgreements, needsAgreements } = require('../lib/apple-api.js');
const { change } = require('../../../lib/change.js');
const { resolveConfigValue } = require('../../../lib/config-flow.js');

// Where the brand's identifiers live: the page a prefix is read off of
const APPLE_PORTAL_IDENTIFIERS_URL = 'https://developer.apple.com/account/resources/identifiers/list';

const {
  listBundleIds,
  createBundleId,
  findBundleId,
  listBundleIdCapabilities,
  enableCapability,
} = require('../lib/identifier-manager.js');

/**
 * The brand's own identifier, its prefix asked for only when nothing says one.
 *
 * @param {object} context - Handler context
 * @returns {Promise<string|null>} null when the brand names none and nobody answered
 */
async function ownBundleId(context) {
  const { brandConfig, brandId } = context;
  const known = brandBundleId(brandConfig);
  if (known) return known;

  // A value the brand must supply is ASKED for, not demanded. The
  // service already gated on its App Store Connect credentials, hence
  // `gate: false`; a skip/disable/headless run steps aside warned, because a
  // brand that never set a prefix is an unconfigured brand, not a broken one.
  const prefix = await resolveConfigValue(context, {
    path: 'certificates.providers.apple.bundleIdPrefix',
    label: 'Apple bundle id prefix',
    entry: {
      url: APPLE_PORTAL_IDENTIFIERS_URL,
      message: 'Apple bundle id prefix (reverse-DNS, e.g. com.yourcompany):',
    },
    disablePath: SERVICE_SWITCHES.certificates.path,
    gate: false,
  });

  return prefix ? composeBundleId(prefix, brandId) : null;
}

/**
 * Ensure one app's identifier exists with its capabilities.
 *
 * @param {object} context - Handler context
 * @param {{ bundleId: string, name: string, capabilities: string[] }} app
 * @param {object[]} existing - Every bundle ID of the account
 * @returns {Promise<object|null>} Apple's record of it, null when there is none yet
 */
async function ensureIdentifier(context, { bundleId, name, capabilities }, existing) {
  const { appleClient, options = {} } = context;
  console.log(`      ${chalk.dim('•')} ${chalk.cyan(bundleId)} ${chalk.dim(`(${name})`)}`);

  let record = findBundleId(existing, bundleId);
  let missing = capabilities;

  if (record) {
    console.log(`        ${chalk.green('✓')} Bundle ID exists ${chalk.dim(`(${record.attributes.platform})`)}`);

    if (capabilities.length > 0) {
      const existingCaps = await listBundleIdCapabilities(appleClient, record.id);
      const existingCapTypes = existingCaps.map((cap) => cap.attributes.capabilityType);
      missing = capabilities.filter((cap) => !existingCapTypes.includes(cap));

      if (missing.length === 0) {
        console.log(`        ${chalk.dim(`✓ All ${capabilities.length} capability(ies) enabled`)}`);
      }
    }
  } else {
    const made = await change(context, {
      what: `create bundle ID ${bundleId}`,
      write: () => createBundleId(appleClient, bundleId, name, 'IOS'),
      known: needsAgreements,
    });
    if (!made && !options.dryRun) return null;
    record = made?.answer || null;
  }

  for (const capability of missing) {
    await change(context, {
      what: `enable ${capability} on ${bundleId}`,
      write: () => enableCapability(appleClient, record.id, capability),
      known: needsAgreements,
    });
  }

  return record;
}

module.exports = catchAgreements(async (context) => {
  const { appleClient, brandConfig, brandId } = context;

  const platforms = applePlatforms(brandConfig);
  const identifier = platforms.length > 0 ? await ownBundleId(context) : null;
  const waits = platforms.length > 0 && !identifier;

  if (waits) {
    console.log(`      ${chalk.yellow('⚠')} No ${chalk.cyan('certificates.providers.apple.bundleIdPrefix')}: the bundle ID is <prefix>.<brand.id with dashes as dots>`);
  } else if (!identifier) {
    console.log(`      ${chalk.dim('⊘ No desktop or mobile target: only the listed apps are registered')}`);
  }

  // Read after the prefix is answered: the brand's own is one of them when it is sent to
  const apps = appleApps(brandConfig);
  const own = identifier && (apps.find(({ bundleId }) => bundleId === identifier) || {
    bundleId: identifier,
    name: brandConfig.brand?.name || brandId,
    capabilities: brandConfig.certificates.providers?.apple?.capabilities || [],
  });
  const listed = apps.filter(({ bundleId }) => bundleId !== identifier);

  let record = null;
  if (own || listed.length > 0) {
    const existing = await listBundleIds(appleClient);
    console.log(`      ${chalk.green('✓')} Found ${existing.length} existing bundle IDs`);

    if (own) record = await ensureIdentifier(context, own, existing);
    for (const app of listed) await ensureIdentifier(context, app, existing);
  }

  return {
    // A dry run made none, so there is no id to hand on
    ...(record ? { state: { bundleId: { identifier, id: record.id, platforms } } } : {}),
    ...(waits ? {
      status: 'warned',
      reason: 'no certificates.providers.apple.bundleIdPrefix',
      output: { bundleIds: { skipped: 'no bundleIdPrefix' } },
    } : {}),
  };
});
