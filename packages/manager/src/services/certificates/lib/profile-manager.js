/**
 * Provisioning profile CRUD + the cert-type → profile-type mapping.
 * Profiles bind a bundle ID + certificate (+ devices for development
 * profiles), so they're per-brand even though certificates are one set
 * per Apple Developer account.
 */
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;

const { API_BASE } = require('./apple-api.js');

/**
 * Cert type → the provisioning profile type that consumes it, `null` for a
 * type that needs none (the walk skips those outright).
 *
 * DEVELOPER_ID types need none:
 * Developer ID is DIRECT distribution, signed and notarized, and a Mac runs it
 * with no profile embedded at all. A profile is only for entitlements Apple
 * reviews, which a direct-distribution app does not carry. Requesting one
 * anyway produced a per-brand file every build then had to be told to ignore,
 * and a stale one in a target dir was the only thing validate-certs had to
 * complain about. Installer types already needed none.
 */
const CERT_TYPE_TO_PROFILE_TYPE = {
  DEVELOPMENT: 'IOS_APP_DEVELOPMENT',
  IOS_DISTRIBUTION: 'IOS_APP_STORE',
  MAC_INSTALLER_DISTRIBUTION: null,
  MAC_APP_DISTRIBUTION: 'MAC_APP_STORE',
  DEVELOPER_ID_APPLICATION: null,
  DEVELOPER_ID_APPLICATION_G2: null,
  DEVELOPER_ID_INSTALLER: null,
  DEVELOPER_ID_INSTALLER_G2: null,
};

function getProfileTypeForCertType(certType) {
  return CERT_TYPE_TO_PROFILE_TYPE[certType];
}

/**
 * Whether a cert type applies to a platform: IOS_DISTRIBUTION → IOS only;
 * MAC_* and DEVELOPER_ID_* → MACOS only; DEVELOPMENT → both.
 */
function certAppliesToPlatform(certType, platform) {
  if (platform === 'IOS') return certType.includes('IOS') || certType === 'DEVELOPMENT';
  if (platform === 'MACOS') return certType.includes('MAC') || certType.includes('DEVELOPER_ID') || certType === 'DEVELOPMENT';
  return false;
}

/**
 * List every profile of the account, each with the bundle ID it was made for: Apple names that
 * one only to a caller that asks for it.
 */
async function listProfiles(client) {
  return client.paginate(`${API_BASE}/profiles?include=bundleId&limit=200`);
}

async function listDevices(client) {
  return client.paginate(`${API_BASE}/devices?limit=200`);
}

/**
 * Download a provisioning profile's content to disk as .mobileprovision.
 */
async function downloadProfile(client, profileId, outputPath) {
  const data = await client.request(`${API_BASE}/profiles/${profileId}`);
  const profileContent = data?.data?.attributes?.profileContent;
  if (!profileContent) {
    throw new Error(`Profile ${profileId} has no profileContent`);
  }
  jetpack.write(outputPath, Buffer.from(profileContent, 'base64'));
  console.log(`        ${chalk.green('✓')} Downloaded ${chalk.gray(outputPath)}`);
}

/**
 * Create a provisioning profile linking a bundle ID + cert (+ devices for
 * development profiles).
 */
async function createProfile(client, name, profileType, bundleIdId, certificateIds, deviceIds = []) {
  const body = {
    data: {
      type: 'profiles',
      attributes: { name, profileType },
      relationships: {
        bundleId: { data: { type: 'bundleIds', id: bundleIdId } },
        certificates: {
          data: certificateIds.map((id) => ({ type: 'certificates', id })),
        },
      },
    },
  };

  if (deviceIds.length > 0) {
    body.data.relationships.devices = {
      data: deviceIds.map((id) => ({ type: 'devices', id })),
    };
  }

  const data = await client.request(`${API_BASE}/profiles`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return data.data;
}

/** Whether a profile was made for a bundle ID, by Apple's own id of it. */
const isMadeFor = (profile, bundleIdId) => profile.relationships.bundleId.data?.id === bundleIdId;

const isExpired = ({ attributes }) => new Date(attributes.expirationDate) <= new Date();

/** Whether Apple turned a profile invalid: a capability of its app id changed since, for one. */
const isInvalid = ({ attributes }) => attributes.profileState === 'INVALID';

/**
 * Find a profile matching the exact name + type that Apple still takes, made for this bundle ID:
 * a brand that changes its identifier keeps its name, and a build is refused with the old one's.
 */
function findValidProfile(existingProfiles, profileType, profileName, bundleIdId) {
  return existingProfiles.find((profile) => {
    return profile.attributes.profileType === profileType
      && profile.attributes.name === profileName
      && isMadeFor(profile, bundleIdId)
      && !isExpired(profile)
      && !isInvalid(profile);
  }) || null;
}

/**
 * What stands in the way of a new profile's name at Apple, in words: each profile that has it
 * and is no good, with why. Omega deletes none, so the person needs to know which one to.
 *
 * @param {object} client - The App Store Connect client
 * @param {object[]} existingProfiles - listProfiles' answer
 * @param {string} profileName
 * @param {string} bundleIdId - Apple's own id of the bundle ID the new one is for
 * @returns {Promise<string[]>} e.g. `Acme - MAC_APP_DISTRIBUTION (MACOS) (ABC123, made for com.acme.old)`
 */
async function describeOldProfiles(client, existingProfiles, profileName, bundleIdId) {
  const olds = existingProfiles.filter((profile) => profile.attributes.name === profileName);

  return Promise.all(olds.map(async (profile) => {
    const why = isMadeFor(profile, bundleIdId) ? whyOver(profile) : await madeFor(client, profile);

    return `${profile.attributes.name} (${profile.id}, ${why})`;
  }));
}

/** Why a profile of the right bundle ID is no good. */
function whyOver(profile) {
  const { profileType, expirationDate } = profile.attributes;
  if (isExpired(profile)) return `expired ${expirationDate.split('T')[0]}`;

  return isInvalid(profile) ? 'invalid since its app id or its certificate changed' : `of the type ${profileType}`;
}

/** The bundle ID a profile was made for, which can be gone from the account itself. */
async function madeFor(client, { id }) {
  const bundleId = await client.request(`${API_BASE}/profiles/${id}/bundleId`, { allow404: true });

  return `made for ${bundleId?.data?.attributes?.identifier || 'an app id that is gone'}`;
}

/**
 * Whether a file on disk is this very profile: the signed file holds its UUID in plain text.
 */
function isProfileFile(file, profile) {
  return jetpack.read(file, 'buffer').includes(profile.attributes.uuid);
}

module.exports = {
  getProfileTypeForCertType,
  certAppliesToPlatform,
  listProfiles,
  listDevices,
  downloadProfile,
  createProfile,
  findValidProfile,
  describeOldProfiles,
  isProfileFile,
};
