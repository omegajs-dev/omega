/**
 * Ensure provisioning profiles exist for the brand's bundle ID × every
 * applicable cert type/platform combo, downloading each to the place the
 * APPLE_PROFILE row names. A profile of another bundle ID counts as missing, and
 * so does an expired one, or one Apple turned invalid: a changed capability does that,
 * so this runs after bundle-ids. The brand's own folder keeps the profiles of
 * sibling brands apart in the company's shared tree.
 *
 * Reads the bundle ID + certificateMap the previous handlers stashed in
 * state. Device lists are fetched lazily, only when a development
 * profile actually needs creating.
 */
const chalk = require('chalk').default;
const { applePlatforms } = require('@omega.js/config');
const { catchAgreements, needsAgreements } = require('../lib/apple-api.js');
const { change } = require('../../../lib/change.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

const {
  listProfiles,
  listDevices,
  downloadProfile,
  createProfile,
  findValidProfile,
  describeOldProfiles,
  isProfileFile,
  getProfileTypeForCertType,
  certAppliesToPlatform,
} = require('../lib/profile-manager.js');

const APPLE_PORTAL_PROFILES_URL = 'https://developer.apple.com/account/resources/profiles/list';

module.exports = catchAgreements(async (context) => {
  const { appleClient, signingFile, brandConfig, brandId, serviceData } = context;
  const dryRun = context.options?.dryRun || false;

  // Xcode makes the profile of a listed app for the build it signs
  if (applePlatforms(brandConfig).length === 0) {
    console.log(`      ${chalk.dim('⊘ No desktop or mobile target: no profile is needed')}`);
    return;
  }

  // The step that makes a bundle ID or a certificate says itself why there is none
  const bundleId = serviceData?.bundleId;
  if (!bundleId?.id) {
    console.log(`      ${chalk.dim('⊘ No bundle ID yet: a profile follows once it exists')}`);
    return;
  }

  const certificateMap = serviceData?.certificateMap || {};
  if (Object.keys(certificateMap).length === 0) {
    console.log(`      ${chalk.dim('⊘ No certificates yet: a profile follows once one exists')}`);
    return;
  }

  const profileCertTypes = brandConfig.certificates.providers?.apple?.profiles || [];
  const brandName = brandConfig.brand?.name || brandId;

  const existingProfiles = await listProfiles(appleClient);
  console.log(`      ${chalk.green('✓')} Found ${existingProfiles.length} existing profiles`);

  const profileMap = {};
  let deviceIds = null;

  for (const platform of bundleId.platforms) {
    for (const certType of profileCertTypes) {
      if (!certAppliesToPlatform(certType, platform)) {
        continue;
      }

      const profileType = getProfileTypeForCertType(certType);
      if (!profileType) {
        continue; // e.g. MAC_INSTALLER_DISTRIBUTION — no profile needed
      }

      const cert = certificateMap[certType];
      if (!cert) {
        console.log(`      ${chalk.yellow('⚠')} Skipping ${chalk.cyan(certType)} (${platform}): cert not available`);
        continue;
      }

      const profileName = `${brandName} - ${certType} (${platform})`;
      const profileKey = `${certType.toLowerCase()}-${platform.toLowerCase()}`;
      const local = signingFile('APPLE_PROFILE', { brandId, type: certType, platform });

      console.log(`      ${chalk.dim('•')} ${chalk.cyan(profileName)}`);

      const validProfile = findValidProfile(existingProfiles, profileType, profileName, bundleId.id);

      if (validProfile) {
        profileMap[profileKey] = { id: validProfile.id, expirationDate: validProfile.attributes.expirationDate };

        // A file here can be of an earlier profile, made anew on another computer since
        if (!local.path || !isProfileFile(local.path, validProfile)) {
          if (dryRun) {
            dryRunPlan(`download the profile ${profileName}`);
          } else {
            await downloadProfile(appleClient, validProfile.id, local.home);
          }
        } else {
          console.log(`        ${chalk.green('✓')} Valid profile exists ${chalk.dim(`(expires ${validProfile.attributes.expirationDate})`)}`);
        }
        continue;
      }

      // A cert known only from its local file has no API id to link the
      // profile to — the account's API key lacks permission to list it.
      if (cert.id === 'manual') {
        console.log(`        ${chalk.yellow('⚠')} Cert known only from the local file (API didn't list it): cannot create the profile; check the API key's permissions`);
        continue;
      }

      // Development profiles bind devices; distribution profiles don't
      const requiresDevices = profileType === 'IOS_APP_DEVELOPMENT' || profileType === 'MAC_APP_DEVELOPMENT';
      if (requiresDevices && deviceIds === null && !dryRun) {
        const devices = await listDevices(appleClient);
        deviceIds = devices.map((d) => d.id);
        console.log(`      ${chalk.green('✓')} Found ${devices.length} registered devices`);
      }

      // Apple can refuse a name that is taken, and nothing here is ever deleted at Apple
      const olds = (await describeOldProfiles(appleClient, existingProfiles, profileName, bundleId.id)).join(' and ');
      if (olds) console.log(`        ${chalk.dim(`→ No good for ${bundleId.identifier}: ${olds}`)}`);
      const made = await change(context, {
        what: `create the profile ${profileName}`,
        write: () => createProfile(appleClient, profileName, profileType, bundleId.id, [cert.id], requiresDevices ? deviceIds : []),
        known: needsAgreements,
        ...(olds ? { help: `If Apple says the name is taken, delete ${olds} at ${APPLE_PORTAL_PROFILES_URL}, then run again` } : {}),
      });
      if (!made) continue;

      const newProfile = made.answer;
      await downloadProfile(appleClient, newProfile.id, local.home);
      profileMap[profileKey] = { id: newProfile.id, expirationDate: newProfile.attributes.expirationDate };
    }
  }

  return { state: { profiles: profileMap } };
});
