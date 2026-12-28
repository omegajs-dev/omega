/**
 * Ensure the account's signing certificates exist and are on disk: the Apple
 * account is reconciled, not the brand, since one set signs all of its apps.
 *
 * REUSE, never mint over a valid cert: Apple only issues so many. A valid cert
 * whose private key no level holds is an ERROR with the fix in it, and no create
 * call happens on that path. A type that cannot produce a .p12 is an ERROR too, since
 * the mac build that reads it would ship unsigned.
 *
 * Every outcome per type: docs/manager/certificates.md.
 */
const chalk = require('chalk').default;
const { applePlatforms } = require('@omega.js/config');
const { certificateExpiry, EXPIRY_WARN_DAYS } = require('@omega.js/devkit/certs');
const { catchAgreements, needsAgreements } = require('../lib/apple-api.js');
const { change } = require('../../../lib/change.js');
const { canPrompt, dryRunPlan } = require('../../../lib/run-gates.js');
const { runManualCertWalkthrough } = require('../lib/manual-walkthrough.js');

const {
  listCertificates,
  downloadCertificate,
  createCertificate,
  getCSRContent,
  exportToP12,
  findValidCertificate,
  validateManualCertificate,
} = require('../lib/certificate-manager.js');

const APPLE_PORTAL_CERTIFICATES_URL = 'https://developer.apple.com/account/resources/certificates/list';

/** Trim an API cert record to the fields the later operations need. */
function trimCert(cert) {
  return {
    id: cert.id,
    certificateType: cert.attributes.certificateType,
    expirationDate: cert.attributes.expirationDate,
  };
}

/**
 * What an export result MEANS for a configured type. `current` and a real
 * export are both signing material; anything else is a rung that cannot produce
 * it, which is an error with the fix in it.
 *
 * @param {string} type - Certificate type.
 * @param {object} result - The exportToP12 return.
 * @param {Function} signingFile - The service's lookup of a signing file's row.
 * @returns {string|null} The failure message, or null when the type has its .p12.
 */
function exportFailure(type, result, signingFile) {
  if (result.exported || result.reason === 'current') {
    return null;
  }

  if (result.reason === 'no-key') {
    return `${type}: the certificate is valid but there is no private key at ${signingFile('APPLE_PRIVATE_KEY', { type }).places.join(' or ')}, so no .p12 can be exported. `
      + 'Copy it there from the machine whose CSR created the certificate, '
      + `or revoke the certificate at ${APPLE_PORTAL_CERTIFICATES_URL} and re-run to issue one from a CSR this machine holds.`;
  }

  if (result.reason === 'no-certificate') {
    return `${type}: no certificate at ${signingFile('APPLE_CERTIFICATE', { type }).places.join(' or ')}, so no .p12 can be exported.`;
  }

  return `${type}: .p12 export failed (${result.reason}).`;
}

/**
 * Print the export outcome in the walk's voice and hand back the failure, if
 * any.
 */
function reportExport(type, result, signingFile) {
  if (result.exported) {
    console.log(`        ${chalk.green('✓')} Exported .p12 ${chalk.gray(result.p12Path)}`);
  }

  const failure = exportFailure(type, result, signingFile);
  if (failure) {
    console.log(`        ${chalk.red('✗')} ${failure}`);
  }

  return failure;
}

/**
 * The validity rung for a type's local certificate: one line per type, always
 * (a cert nobody measured is a cert that expires in CI). Three outcomes, the
 * SAME three the desktop's validate-certs step reports, over the same reader.
 *
 * @param {string} type - Certificate type.
 * @param {string} certPath - The local .cer.
 * @param {object} options - `env`, the environment openssl runs in.
 * @returns {{ level: 'success'|'warned'|'error', message: string|null }}
 */
function reportValidity(type, certPath, { env }) {
  let expiry;
  try {
    expiry = certificateExpiry(certPath, { env });
  } catch (error) {
    console.log(`        ${chalk.red('✗')} ${error.message}`);
    return { level: 'error', message: `${type}: ${error.message}` };
  }

  const date = expiry.expiresAt.toISOString().split('T')[0];

  if (expiry.daysLeft < 0) {
    console.log(`        ${chalk.red('✗')} EXPIRED ${date} ${chalk.dim(`(${Math.abs(expiry.daysLeft)} days ago)`)}`);
    return { level: 'error', message: `${type}: the certificate EXPIRED on ${date}. Revoke it at ${APPLE_PORTAL_CERTIFICATES_URL}, delete the local .cer and re-run.` };
  }

  if (expiry.daysLeft < EXPIRY_WARN_DAYS) {
    console.log(`        ${chalk.yellow('⚠')} expires ${date} ${chalk.yellow(`(${expiry.daysLeft} days)`)}`);
    return { level: 'warned', message: `${type}: expires ${date} (${expiry.daysLeft} days left)` };
  }

  console.log(`        ${chalk.dim(`expires ${date} (${expiry.daysLeft} days)`)}`);
  return { level: 'success', message: null };
}

module.exports = catchAgreements(async (context) => {
  const { appleClient, appleSecrets, signingFile, brandConfig, keychainImport } = context;
  const { dryRun = false, env } = context.options || {};

  if (applePlatforms(brandConfig).length === 0) {
    console.log(`      ${chalk.dim('⊘ No desktop or mobile target: no certificate is needed')}`);
    return;
  }

  const appleConfig = brandConfig.certificates.providers?.apple || {};
  const certConfigs = appleConfig.certificates || [];
  const certificatePassword = appleSecrets.certificatePassword || '';

  // List once. An account without admin API access may not read the list, and a type whose
  // certificate is made by hand is judged from its file. Any other type cannot be judged
  // without it: nothing is made or written, and the step ends on Apple's reason.
  let existingCerts = [];
  let unlisted = null;
  try {
    existingCerts = await listCertificates(appleClient);
    console.log(`      ${chalk.green('✓')} Found ${existingCerts.length} existing certificates`);
  } catch (error) {
    const byHand = certConfigs.filter((c) => c.manual);
    if (byHand.length === 0) throw error;

    console.log(`      ${chalk.yellow('⚠')} Could not list certificates via API: ${chalk.gray(error.message)}`);
    if (byHand.length < certConfigs.length) unlisted = error;
  }

  const certificateMap = {};
  const failures = [];
  let manualMissing = 0;
  let expiringSoon = 0;

  // One type's whole verdict: the export, then the validity of what is on disk.
  const finish = (type) => {
    if (dryRun) {
      return;
    }

    const failure = unlisted ? null : reportExport(type, exportToP12(type, signingFile, certificatePassword, { env }), signingFile);
    if (failure) {
      failures.push(failure);
    }

    const local = signingFile('APPLE_CERTIFICATE', { type }).path;
    if (!local) {
      return;
    }

    const validity = reportValidity(type, local, { env });
    if (validity.level === 'error') {
      failures.push(validity.message);
    } else if (validity.level === 'warned') {
      expiringSoon++;
    }
  };

  for (const certConfig of certConfigs) {
    const { type, manual } = certConfig;
    if (unlisted && !manual) continue;

    console.log(`      ${chalk.dim('•')} ${chalk.cyan(type)}`);

    const validCert = findValidCertificate(existingCerts, type);
    const local = signingFile('APPLE_CERTIFICATE', { type });

    if (validCert) {
      certificateMap[type] = trimCert(validCert);

      if (!local.path) {
        if (dryRun) {
          dryRunPlan(`download the .cer of ${type} + export its .p12`);
          continue;
        }
        await downloadCertificate(appleClient, validCert.id, local.home);
      } else {
        const reused = local.level === 'company' ? ` ${chalk.dim('(reused from company)')}` : '';
        console.log(`        ${chalk.green('✓')} Valid cert exists${reused}`);
      }

      finish(type);
      continue;
    }

    if (manual) {
      let validation = validateManualCertificate(local.path, { env });

      // Interactive rescue: only the Account Holder can CREATE Developer ID
      // certs (portal-only, no API path), but the CSR, the download, and the
      // install are ours to automate. Non-interactive runs keep the
      // print-and-warn + converge-on-rerun contract below.
      if (!validation.valid && !unlisted && canPrompt(context.options)) {
        const { installed } = await runManualCertWalkthrough({
          type,
          certPath: local.home,
          signingFile,
          teamId: appleSecrets.teamId,
          env,
        });
        if (installed) {
          validation = validateManualCertificate(local.home, { env });
        }
      }

      if (validation.valid) {
        // Looked up again: the walkthrough may just have put it there
        const { level } = signingFile('APPLE_CERTIFICATE', { type });
        const reused = level === 'company' ? ` ${chalk.dim('(reused from company)')}` : '';
        console.log(`        ${chalk.green('✓')} Local file valid${reused}`);
        certificateMap[type] = {
          id: 'manual',
          certificateType: type,
          expirationDate: validation.expiresAt.toISOString(),
        };
        finish(type);
      } else {
        console.log(`        ${chalk.red('✗')} ${validation.reason}: Apple requires Account Holder login to issue this type`);
        console.log(`        ${chalk.gray('→')} Download the .cer from ${chalk.cyan(APPLE_PORTAL_CERTIFICATES_URL)}`);
        console.log(`        ${chalk.gray('→')} Save it to ${chalk.gray(local.home)} and re-run`);
        manualMissing++;
      }
      continue;
    }

    // Nothing valid on the account for this type: minting is the only path
    const made = await change(context, {
      what: `create the ${type} certificate`,
      write: () => createCertificate(appleClient, type, getCSRContent(type, signingFile, appleSecrets.teamId, { env })),
      known: needsAgreements,
    });
    if (!made) continue;

    await downloadCertificate(appleClient, made.answer.id, local.home);
    certificateMap[type] = trimCert(made.answer);
    finish(type);
  }

  if (unlisted) throw unlisted;

  // Import each config-listed type's one .p12 into the login keychain (macOS only):
  // the file a build signs with, never both levels' of one type
  if (!dryRun) {
    keychainImport({
      p12Files: certConfigs.map(({ type }) => signingFile('CSC_LINK', { type }).path).filter(Boolean),
      keychainPassword: appleSecrets.keychainPassword,
      certificatePassword,
      env,
    });
  }

  const missing = {
    ...(manualMissing > 0 ? { manualMissing } : {}),
    ...(expiringSoon > 0 ? { expiringSoon } : {}),
  };

  if (failures.length > 0) {
    console.log(`      ${chalk.red('✗')} ${failures.length} certificate(s) cannot produce signing material`);
    return {
      state: { certificateMap },
      output: { certificates: { ...missing, failed: failures.length } },
      status: 'error',
      error: failures.join(' '),
    };
  }

  if (manualMissing > 0 || expiringSoon > 0) {
    const reasons = [
      ...(manualMissing > 0 ? [`${manualMissing} manual cert(s) missing: download them from the Apple Developer portal`] : []),
      ...(expiringSoon > 0 ? [`${expiringSoon} certificate(s) expire within ${EXPIRY_WARN_DAYS} days`] : []),
    ];
    console.log(`      ${chalk.yellow('⚠')} ${reasons.join('; ')}`);
    return {
      state: { certificateMap },
      output: { certificates: missing },
      status: 'warned',
      reason: reasons.join('; '),
    };
  }

  return { state: { certificateMap } };
});
