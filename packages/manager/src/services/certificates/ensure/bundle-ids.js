/**
 * Ensure the brand's bundle ID exists with the required capabilities.
 *
 * Bundle ID = composeBundleId(certificates.providers.apple.bundleIdPrefix, brand.id)
 * — reverse-DNS prefix (config; the onboard wizard derives it from the
 * company/brand domain, and a brand without one is ASKED) + the brand
 * id with hyphens as dots, e.g.
 * com.itwcreativeworks.omega.playground. Platforms derive from the enabled
 * targets (desktop → MACOS, mobile → IOS) and ride the returned state for
 * the profiles handler.
 */
const chalk = require('chalk').default;
const { hasTargetOfType, composeBundleId } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { catchAgreements, needsAgreements } = require('../lib/apple-api.js');
const { change } = require('../../../lib/change.js');
const { resolveConfigValue } = require('../../../lib/config-flow.js');

// Where the brand's identifiers live — the page a prefix is read off of
const APPLE_PORTAL_IDENTIFIERS_URL = 'https://developer.apple.com/account/resources/identifiers/list';

const {
  listBundleIds,
  createBundleId,
  findBundleId,
  listBundleIdCapabilities,
  enableCapability,
} = require('../lib/identifier-manager.js');

module.exports = catchAgreements(async (context) => {
  const { appleClient, brandConfig, brandId, options = {} } = context;

  const appleConfig = brandConfig.certificates.providers?.apple || {};

  // A value the brand must supply is ASKED for, not demanded. The
  // service already gated on its App Store Connect credentials, hence
  // `gate: false`; a skip/disable/headless run steps aside warned, because a
  // brand that never set a prefix is an unconfigured brand, not a broken one.
  const prefix = appleConfig.bundleIdPrefix || await resolveConfigValue(context, {
    path: 'certificates.providers.apple.bundleIdPrefix',
    label: 'Apple bundle id prefix',
    entry: {
      url: APPLE_PORTAL_IDENTIFIERS_URL,
      message: 'Apple bundle id prefix (reverse-DNS, e.g. com.yourcompany):',
    },
    disablePath: SERVICE_SWITCHES.certificates.path,
    gate: false,
  });

  if (!prefix) {
    console.log(`      ${chalk.yellow('⚠')} No ${chalk.cyan('certificates.providers.apple.bundleIdPrefix')}: the bundle ID is <prefix>.<brand.id with dashes as dots>`);
    return { status: 'warned', reason: 'no certificates.providers.apple.bundleIdPrefix', output: { bundleIds: { skipped: 'no bundleIdPrefix' } } };
  }

  const bundleIdentifier = composeBundleId(prefix, brandId);
  const platforms = [
    ...(hasTargetOfType(brandConfig, 'mobile') ? ['IOS'] : []),
    ...(hasTargetOfType(brandConfig, 'desktop') ? ['MACOS'] : []),
  ];
  const capabilities = appleConfig.capabilities || [];
  const brandName = brandConfig.brand?.name || brandId;

  const existingBundleIds = await listBundleIds(appleClient);
  console.log(`      ${chalk.green('✓')} Found ${existingBundleIds.length} existing bundle IDs`);
  console.log(`      ${chalk.dim('•')} ${chalk.cyan(bundleIdentifier)} ${chalk.dim(`(${brandName})`)}`);

  let record = findBundleId(existingBundleIds, bundleIdentifier);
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
      what: `create bundle ID ${bundleIdentifier}`,
      write: () => createBundleId(appleClient, bundleIdentifier, brandName, 'IOS'),
      known: needsAgreements,
    });
    if (!made && !options.dryRun) return;
    record = made?.answer;
  }

  for (const capability of missing) {
    await change(context, {
      what: `enable ${capability} on ${bundleIdentifier}`,
      write: () => enableCapability(appleClient, record.id, capability),
      known: needsAgreements,
    });
  }

  // A dry run made none, so there is no id to hand on
  if (!record) return;

  return {
    state: {
      bundleId: { identifier: bundleIdentifier, id: record.id, platforms },
    },
  };
});
