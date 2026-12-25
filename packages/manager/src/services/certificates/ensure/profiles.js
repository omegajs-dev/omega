/**
 * Ensure provisioning profiles exist for the brand's bundle ID × every
 * applicable cert type/platform combo, downloading each to the signing tree's
 * profiles/{BRAND_ID}/{CERT_TYPE}/{PLATFORM}.mobileprovision
 * (delete the local file to force a re-download). The brand segment matters:
 * a new profile lands in the company's shared tree, but it binds ONE bundle
 * ID, so without the segment sibling brands overwrite each other's.
 *
 * Reads the bundle ID + certificateMap the previous handlers stashed in
 * state. Device lists are fetched lazily, only when a development
 * profile actually needs creating.
 */
const { join } = require('node:path');
const chalk = require('chalk').default;
const { catchAgreements, needsAgreements } = require('../lib/apple-api.js');
const { change } = require('../../../lib/change.js');
const { dryRunPlan } = require('../../../lib/run-gates.js');

const {
  listProfiles,
  listDevices,
  downloadProfile,
  createProfile,
  findValidProfile,
  getProfileTypeForCertType,
  certAppliesToPlatform,
} = require('../lib/profile-manager.js');

module.exports = catchAgreements(async (context) => {
  const { appleClient, tree, brandConfig, brandId, serviceData } = context;
  const dryRun = context.options?.dryRun || false;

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
      const profileFile = join('profiles', brandId, certType, `${platform}.mobileprovision`);

      console.log(`      ${chalk.dim('•')} ${chalk.cyan(profileName)}`);

      const validProfile = findValidProfile(existingProfiles, profileType, profileName);

      if (validProfile) {
        profileMap[profileKey] = { id: validProfile.id, expirationDate: validProfile.attributes.expirationDate };

        if (!tree.find(profileFile)) {
          if (dryRun) {
            dryRunPlan(`download the profile ${profileName}`);
          } else {
            await downloadProfile(appleClient, validProfile.id, tree.path(profileFile));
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

      const made = await change(context, {
        what: `create the profile ${profileName}`,
        write: () => createProfile(appleClient, profileName, profileType, bundleId.id, [cert.id], requiresDevices ? deviceIds : []),
        known: needsAgreements,
      });
      if (!made) continue;

      const newProfile = made.answer;
      await downloadProfile(appleClient, newProfile.id, tree.path(profileFile));
      profileMap[profileKey] = { id: newProfile.id, expirationDate: newProfile.attributes.expirationDate };
    }
  }

  return { state: { profiles: profileMap } };
});
