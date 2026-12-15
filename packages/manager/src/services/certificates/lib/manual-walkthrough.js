/**
 * Interactive walkthrough for portal-only certificate types (DEVELOPER_ID_*).
 * Apple's API can list and download these, but only the Account Holder can
 * CREATE them, in the portal UI. So this automates everything around that one
 * step: it stages the CSR in Downloads, opens the create page, and polls for the
 * issued .cer, installing it only when it provably pairs with our key and names
 * the expected certificate type.
 */
const { homedir } = require('node:os');
const { join, basename } = require('node:path');
const jetpack = require('fs-jetpack');
const chalk = require('chalk').default;
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');

const {
  getCSRContent,
  validateManualCertificate,
  certificateMatchesKey,
  getCertificateCommonName,
} = require('./certificate-manager.js');

const PORTAL_CREATE_URL = 'https://developer.apple.com/account/resources/certificates/add';

// Portal option labels by config type prefix — the radio button the Account
// Holder must pick on the create page, and the CN prefix Apple stamps on the
// issued certificate (how a wrong-type download is caught).
const PORTAL_LABELS = [
  { prefix: 'DEVELOPER_ID_APPLICATION', label: 'Developer ID Application' },
  { prefix: 'DEVELOPER_ID_INSTALLER', label: 'Developer ID Installer' },
];

/** Where the browser saves: Downloads in the home `env` (default `process.env`) names. */
function downloadsDir({ env = process.env } = {}) {
  return join(env.HOME || homedir(), 'Downloads');
}

function portalLabelOf(type) {
  const match = PORTAL_LABELS.find((entry) => type.startsWith(entry.prefix));
  return match ? match.label : type;
}

/**
 * Find the issued .cer among the candidates: the target path itself (the
 * user saved straight to the printed path) or any .cer that landed in the
 * downloads dir since the walkthrough started. A candidate is accepted only
 * when it pairs with the pipeline's private key (modulus match — proof it
 * was issued from OUR CSR) and carries the expected CN prefix (catches
 * creating the wrong Developer ID type from the right CSR). Rejections are
 * remembered so each bad file warns once, not every poll tick.
 *
 * @returns {string|null} - Path of the accepted .cer, or null
 */
function findIssuedCert({ certPath, keyPath, portalLabel, startedAt, rejected, env }) {
  const downloads = downloadsDir({ env });
  const candidates = [];

  if (jetpack.exists(certPath)) {
    candidates.push(certPath);
  }

  for (const name of jetpack.list(downloads) || []) {
    if (!name.toLowerCase().endsWith('.cer')) {
      continue;
    }
    const candidate = join(downloads, name);
    const modified = jetpack.inspect(candidate, { times: true })?.modifyTime;
    if (modified && modified.getTime() >= startedAt) {
      candidates.push(candidate);
    }
  }

  for (const candidate of candidates) {
    if (rejected.has(candidate)) {
      continue;
    }
    if (!validateManualCertificate(candidate, { env }).valid) {
      continue;
    }

    if (!certificateMatchesKey(candidate, keyPath, { env })) {
      rejected.add(candidate);
      console.log(`\n        ${chalk.yellow('⚠')} ${basename(candidate)} was not issued from the CSR I staged — create the certificate with that exact file`);
      continue;
    }

    const cn = getCertificateCommonName(candidate, { env });
    if (!cn || !cn.startsWith(portalLabel)) {
      rejected.add(candidate);
      console.log(`\n        ${chalk.yellow('⚠')} ${basename(candidate)} is "${cn || 'unreadable'}" — expected a ${portalLabel} certificate`);
      continue;
    }

    return candidate;
  }

  return null;
}

/**
 * Walk the user through creating a portal-only certificate, installed to certPath.
 * The caller re-validates it, as if the file had always been there.
 * @param {Object} options
 * @param {string} options.type - Certificate type (e.g. DEVELOPER_ID_INSTALLER_G2)
 * @param {string} options.certPath - Where the .cer must land
 * @param {object} options.tree - The brand's signing tree (company tier first)
 * @param {string} options.teamId - Apple team ID (CSR subject)
 * @param {object} [options.env] - What the prompts, openssl and the Downloads folder read (default `process.env`)
 * @returns {Promise<{ installed: boolean }>}
 */
async function runManualCertWalkthrough({ type, certPath, tree, teamId, env }) {
  const portalLabel = portalLabelOf(type);
  const startedAt = Date.now();

  // The same CSR machinery as the automatable types: key + CSR generated
  // once, reused forever — the issued cert must pair with this key or the
  // .p12 export (and CI signing) has nothing to pair with.
  getCSRContent(type, tree, teamId, { env });
  const keyPath = tree.find(`csr/${type}/private.key`)?.path || tree.path(`csr/${type}/private.key`);

  // Picker-friendly copy: the portal's file dialog starts in Downloads, and
  // some browsers filter for the .certSigningRequest extension.
  const uploadName = `omega-${type}.certSigningRequest`;
  jetpack.copy(tree.find(`csr/${type}/request.csr`).path, join(downloadsDir({ env }), uploadName), { overwrite: true });

  const g2Note = type.endsWith('_G2')
    ? `\n           ${chalk.dim('(asked for a profile type? choose "G2 Sub-CA")')}`
    : '';
  const steps = [
    `Apple only lets the ${chalk.bold('Account Holder')} create ${chalk.cyan(portalLabel)} certificates, in the portal:`,
    `          1. Sign in as the Account Holder`,
    `          2. Choose ${chalk.bold(portalLabel)} under Software, then Continue${g2Note}`,
    `          3. Upload ${chalk.cyan(uploadName)} — already staged in your Downloads folder`,
    `          4. Download the issued certificate — I'll detect it in Downloads and take it from there`,
  ].join('\n');

  const rejected = new Set();
  const result = await openBrowserAndPoll({
    url: PORTAL_CREATE_URL,
    promptMessage: steps,
    label: 'the Apple Developer portal',
    waitMessage: `Waiting for the issued ${portalLabel} certificate`,
    intervalMs: 3000,
    env,
    check: async () => {
      const found = findIssuedCert({ certPath, keyPath, portalLabel, startedAt, rejected, env });
      if (!found) {
        return { done: false };
      }
      if (found !== certPath) {
        jetpack.copy(found, certPath, { overwrite: true });
      }
      return { done: true, result: found };
    },
  });

  if (result.success) {
    console.log(`        ${chalk.green('✓')} Installed ${chalk.gray(certPath)}`);
  }

  return { installed: Boolean(result.success) };
}

module.exports = { runManualCertWalkthrough, downloadsDir, PORTAL_CREATE_URL };
