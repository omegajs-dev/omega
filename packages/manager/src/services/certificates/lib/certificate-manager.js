/**
 * Certificate CRUD + local key material: list/create/download signing
 * certificates via the App Store Connect API, generate CSRs with openssl,
 * export .cer + private key pairs to Keychain-importable .p12 files, and
 * validate manually-downloaded .cer files. Whatever starts openssl takes
 * `{ env }` (default `process.env`), the environment it runs in and is found on.
 *
 * Apple serves .cer files as DER, which OpenSSL 3 auto-detects. `-legacy` forces
 * the older PBE-SHA1-3DES .p12, since macOS `security import` rejects OpenSSL 3's
 * default format ("MAC verification failed").
 */
const { execFileSync } = require('node:child_process');
const { basename, dirname, join } = require('node:path');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;

const { certificateExpiry } = require('@omega.js/devkit/certs');

const { isStale } = require('../../../lib/stale.js');
const { API_BASE } = require('./apple-api.js');

/**
 * List all certificates (paginated).
 */
async function listCertificates(client) {
  return client.paginate(`${API_BASE}/certificates?limit=200`);
}

/**
 * Download a certificate's .cer content (base64-decoded DER) to disk.
 */
async function downloadCertificate(client, certificateId, outputPath) {
  const data = await client.request(`${API_BASE}/certificates/${certificateId}`);
  const certificateContent = data?.data?.attributes?.certificateContent;
  if (!certificateContent) {
    throw new Error(`Certificate ${certificateId} has no certificateContent`);
  }
  jetpack.write(outputPath, Buffer.from(certificateContent, 'base64'));
  console.log(`        ${chalk.green('✓')} Downloaded ${chalk.gray(outputPath)}`);
}

/**
 * Create a new certificate by submitting a CSR.
 */
async function createCertificate(client, type, csrContent) {
  const data = await client.request(`${API_BASE}/certificates`, {
    method: 'POST',
    body: JSON.stringify({
      data: {
        type: 'certificates',
        attributes: { certificateType: type, csrContent },
      },
    }),
  });
  return data.data;
}

/** The path of a row's file BESIDE another one, whatever level holds that other. */
function besideAs(path, signingFile, name, type) {
  return join(dirname(path), basename(signingFile(name, { type }).home));
}

/**
 * Generate a new RSA-2048 private key + CSR via openssl, at the two paths; returns the
 * cleaned CSR body (no PEM headers/newlines) ready to POST to Apple.
 */
function generateCSR(emailAddress, commonName, { csrPath, keyPath }, { env = process.env } = {}) {
  jetpack.dir(dirname(csrPath));
  const subject = `/emailAddress=${emailAddress}/CN=${commonName}/C=US`;

  execFileSync(
    'openssl',
    ['req', '-nodes', '-newkey', 'rsa:2048', '-keyout', keyPath, '-out', csrPath, '-subj', subject],
    { stdio: 'pipe', env },
  );

  return cleanCSR(jetpack.read(csrPath));
}

/**
 * Get CSR content for a cert type, reusing the one a level holds, else
 * generating a NEW one where its row says, its private key beside it.
 *
 * IMPORTANT: CSR private keys must be preserved across runs. They are
 * paired with the issued certificate, so deleting a CSR private key while a
 * matching cert is active makes the cert unusable for signing.
 */
function getCSRContent(type, signingFile, teamId, { env = process.env } = {}) {
  const { path: existing, home: csrPath } = signingFile('APPLE_CERTIFICATE_REQUEST', { type });

  if (existing) {
    console.log(`        ${chalk.gray('ℹ')} Reusing existing CSR from ${existing}`);
    return cleanCSR(jetpack.read(existing));
  }

  console.log(`        Generating new CSR...`);
  const keyPath = besideAs(csrPath, signingFile, 'APPLE_PRIVATE_KEY', type);
  return generateCSR(`${teamId}@apple.com`, `${type} Certificate`, { csrPath, keyPath }, { env });
}

function cleanCSR(csrContent) {
  return csrContent
    .replace('-----BEGIN CERTIFICATE REQUEST-----', '')
    .replace('-----END CERTIFICATE REQUEST-----', '')
    .replace(/\n/g, '');
}

/**
 * Export the .cer + its private key, each found on its own, to a Keychain-importable .p12
 * BESIDE the .cer, so one level's certificate never overwrites another's; one fresher
 * than the .cer is left alone. It REPORTS, never prints: the verdict is the walk's.
 *
 * @param {string} type - Certificate type (DEVELOPER_ID_APPLICATION_G2, ...).
 * @param {Function} signingFile - The service's lookup of a signing file's row.
 * @param {string} [certificatePassword] - Password the .p12 carries.
 * @returns {{ exported: boolean, keyPath: string|null, p12Path: string|null, reason: string|null }}
 *   `reason` is null on a real export, else one of `no-certificate`,
 *   `current`, `no-key`, `export-failed: <message>`.
 */
function exportToP12(type, signingFile, certificatePassword = '', { env = process.env } = {}) {
  const { path: certPath } = signingFile('APPLE_CERTIFICATE', { type });
  if (!certPath) {
    return { exported: false, keyPath: null, p12Path: null, reason: 'no-certificate' };
  }

  const p12Path = besideAs(certPath, signingFile, 'CSC_LINK', type);
  if (!isStale(certPath, p12Path)) {
    return { exported: false, keyPath: null, p12Path, reason: 'current' };
  }

  const { path: keyPath } = signingFile('APPLE_PRIVATE_KEY', { type });
  if (!keyPath) {
    return { exported: false, keyPath: null, p12Path, reason: 'no-key' };
  }

  // Into place only once whole: a refused export can leave an empty file, which the
  // next run would read as current
  const draft = `${p12Path}.tmp`;
  try {
    // -legacy: macOS `security import` requires the old PKCS12 format.
    // Password rides an env var (-passout env:), never argv, never a shell string.
    execFileSync(
      'openssl',
      ['pkcs12', '-export', '-legacy', '-inkey', keyPath, '-in', certPath, '-out', draft, '-passout', 'env:OMEGA_P12_PASSWORD'],
      { stdio: 'pipe', env: { ...env, OMEGA_P12_PASSWORD: certificatePassword } },
    );
    jetpack.move(draft, p12Path, { overwrite: true });
  } catch (error) {
    jetpack.remove(draft);
    return { exported: false, keyPath, p12Path, reason: `export-failed: ${error.message}` };
  }

  return { exported: true, keyPath, p12Path, reason: null };
}

/**
 * Find a non-expired certificate of the given type, preferring the one
 * that expires furthest in the future.
 */
function findValidCertificate(existingCerts, type) {
  const now = new Date();
  const validCerts = existingCerts.filter((cert) => {
    return cert.attributes.certificateType === type
      && new Date(cert.attributes.expirationDate) > now;
  });

  if (validCerts.length === 0) {
    return null;
  }

  return validCerts.sort((a, b) => {
    return new Date(b.attributes.expirationDate) - new Date(a.attributes.expirationDate);
  })[0];
}

/**
 * Validate a manually-downloaded .cer (exists + not expired) through the ONE
 * expiry reader (`@omega.js/devkit/certs`). Manual types (DEVELOPER_ID_*)
 * can only be downloaded from the developer portal, the API cannot create them.
 *
 * @param {string} certPath - The .cer.
 * @returns {{ valid: boolean, expiresAt: Date|null, daysLeft: number|null, reason: string|null }}
 */
function validateManualCertificate(certPath, { env = process.env } = {}) {
  if (!certPath || !jetpack.exists(certPath)) {
    return { valid: false, expiresAt: null, daysLeft: null, reason: 'file not found' };
  }

  let expiry;
  try {
    expiry = certificateExpiry(certPath, { env });
  } catch (error) {
    return { valid: false, expiresAt: null, daysLeft: null, reason: error.message };
  }

  if (expiry.daysLeft < 0) {
    return { valid: false, ...expiry, reason: 'expired' };
  }

  return { valid: true, ...expiry, reason: null };
}

/**
 * Common Name of a certificate's subject (openssl auto-detects DER/PEM).
 * Apple stamps the portal type into the CN ("Developer ID Installer: Team
 * Name (TEAMID)") — how a downloaded .cer is matched to the expected type.
 *
 * @returns {string|null}
 */
function getCertificateCommonName(certPath, { env = process.env } = {}) {
  try {
    const subject = execFileSync(
      'openssl',
      ['x509', '-subject', '-noout', '-in', certPath],
      { encoding: 'utf8', stdio: 'pipe', env },
    );
    const match = subject.match(/CN\s*=\s*([^,]+)/);
    return match ? match[1].trim() : null;
  } catch (error) {
    return null;
  }
}

module.exports = {
  listCertificates,
  downloadCertificate,
  createCertificate,
  generateCSR,
  getCSRContent,
  exportToP12,
  findValidCertificate,
  validateManualCertificate,
  getCertificateCommonName,
};
