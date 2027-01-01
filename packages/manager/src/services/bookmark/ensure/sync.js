/**
 * Sync the brand's bookmarks to the OMEGA Companion extension: start the
 * WebSocket server the extension connects to, send one OMEGA_BOOKMARK_SYNC
 * message, and wait for its ack.
 *
 * A headless run has no Chrome to talk to, so it skips instead of burning the
 * connect wait. A dry run names the link groups and makes no live read. A group
 * with unmet inputs is simply absent.
 */
const { execFileSync } = require('node:child_process');
const chalk = require('chalk').default;
const { WebSocketServer } = require('ws');
const { sourceRepo, apiAddress, runServiceName, resolvedBrandHost } = require('@omega.js/config');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');
const { isInteractive } = require('@omega.js/devkit/prompt');
const { resolveExtensionPort } = require('../../../lib/automation-client.js');
const { change } = require('../../../lib/change.js');

const CONNECT_TIMEOUT = 10000;
const NOT_CONNECTED = 'NOT_CONNECTED';

/**
 * Deployed Cloud Function names for the project (for per-function log
 * links). Shells out to gcloud; any failure (no gcloud, no auth, no
 * project) is just "no function links".
 */
function getDeployedFunctions(projectId, { env = process.env } = {}) {
  try {
    const output = execFileSync(
      'gcloud',
      ['functions', 'list', `--project=${projectId}`, '--format=value(name)'],
      { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'], env },
    );
    // A name can come as its whole path: projects/<id>/locations/<region>/functions/<name>
    return output.trim().split('\n').filter(Boolean).map((name) => name.split('/').pop());
  } catch {
    return [];
  }
}

/**
 * Build the bookmark link groups from brand config.
 *
 * @param {Object} brandConfig - Merged brand config
 * @param {Array} targets - Discovered target dirs ({ target } consulted)
 * @param {Object} [extras] - { deployedFunctions } (injectable; defaults to none)
 * @returns {Object} { Category: [{ title, url }] }
 */
function generateLinks(brandConfig, targets = [], extras = {}) {
  const links = {};

  const brandUrl = brandConfig.brand?.url;
  const domain = resolvedBrandHost(brandConfig);
  const firebaseProjectId = brandConfig.cloud?.config?.projectId;
  const google = brandConfig.analytics?.providers?.google || {};
  const source = sourceRepo(brandConfig);
  const deployedFunctions = extras.deployedFunctions || [];

  // Cloud Console
  if (firebaseProjectId) {
    const functionLogUrl = (fnName) =>
      `https://console.cloud.google.com/logs/query;query=--%20Date:%20%0A--%20Reason:%20%0Aresource.labels.service_name%3D%22${runServiceName(fnName)}%22%0A--%20textPayload:%22%22;duration=P7D?project=${firebaseProjectId}`;

    links.Cloud = [
      { title: 'Dashboard', url: `https://console.cloud.google.com/home/dashboard?project=${firebaseProjectId}` },
      { title: 'APIs & Services', url: `https://console.cloud.google.com/apis/dashboard?project=${firebaseProjectId}` },
      { title: 'IAM', url: `https://console.cloud.google.com/iam-admin/iam?project=${firebaseProjectId}` },
    ];

    if (deployedFunctions.length > 0) {
      links.Cloud.push({ title: '───────────', url: `https://console.cloud.google.com/functions/list?project=${firebaseProjectId}` });
      for (const fn of deployedFunctions) {
        links.Cloud.push({ title: `${fn}()`, url: functionLogUrl(fn) });
      }
    }
  }

  // Firebase Console
  if (firebaseProjectId) {
    links.Firebase = [
      { title: 'Overview', url: `https://console.firebase.google.com/project/${firebaseProjectId}/overview` },
      { title: 'Settings', url: `https://console.firebase.google.com/project/${firebaseProjectId}/settings/general` },
      { title: 'Authentication', url: `https://console.firebase.google.com/project/${firebaseProjectId}/authentication/users` },
      { title: 'App Check', url: `https://console.firebase.google.com/project/${firebaseProjectId}/appcheck` },
      { title: 'Firestore Database', url: `https://console.firebase.google.com/project/${firebaseProjectId}/firestore` },
      { title: 'Realtime Database', url: `https://console.firebase.google.com/project/${firebaseProjectId}/database` },
      { title: 'Storage', url: `https://console.firebase.google.com/project/${firebaseProjectId}/storage` },
      { title: 'Hosting', url: `https://console.firebase.google.com/project/${firebaseProjectId}/hosting` },
      { title: 'Functions', url: `https://console.firebase.google.com/project/${firebaseProjectId}/functions` },
    ];
  }

  // Analytics
  if (google.accountId && google.propertyId) {
    links.Analytics = [
      { title: 'Reports', url: `https://analytics.google.com/analytics/web/#/a${google.accountId}p${google.propertyId}/reports/intelligenthome` },
      { title: 'Realtime', url: `https://analytics.google.com/analytics/web/#/a${google.accountId}p${google.propertyId}/reports/dashboard?params=_u..nav%3Dmaui` },
      { title: 'Data Streams', url: `https://analytics.google.com/analytics/web/#/a${google.accountId}p${google.propertyId}/admin/streams` },
    ];
  }

  // Search Console
  if (domain) {
    links.Search = [
      { title: 'Performance', url: `https://search.google.com/search-console/performance/search-analytics?resource_id=sc-domain:${domain}` },
      { title: 'Indexing', url: `https://search.google.com/search-console/index?resource_id=sc-domain:${domain}` },
      { title: 'Sitemaps', url: `https://search.google.com/search-console/sitemaps?resource_id=sc-domain:${domain}` },
    ];
  }

  // Stripe Dashboard — per-brand keys, so the key's own account is the
  // dashboard default (no account slug in the URL)
  if (brandConfig.payment?.providers?.stripe) {
    const s = 'https://dashboard.stripe.com';
    links.Stripe = [
      { title: 'Dashboard', url: `${s}/dashboard` },
      { title: 'Products', url: `${s}/products?active=true` },
      { title: 'Customers', url: `${s}/customers` },
      { title: 'Subscriptions', url: `${s}/subscriptions?status=active` },
      { title: 'Radar', url: `${s}/radar` },
      { title: '───────────', url: `${s}/settings` },
      { title: 'Account', url: `${s}/settings/account` },
      { title: 'Profile', url: `${s}/settings/profile` },
      { title: 'Billing', url: `${s}/settings/billing/subscriptions` },
      { title: 'Emails', url: `${s}/settings/emails` },
      { title: 'Payouts', url: `${s}/settings/payouts` },
    ];
  }

  // GitHub: the brand's SOURCE monorepo
  if (source) {
    links.GitHub = [
      { title: 'Repository', url: `https://github.com/${source.slug}` },
      { title: 'Actions', url: `https://github.com/${source.slug}/actions` },
    ];
  }

  // Live URLs
  const liveLinks = [];
  if (brandUrl) {
    liveLinks.push({ title: 'Website', url: brandUrl });
  }
  const api = apiAddress(brandUrl, firebaseProjectId);
  if (api && targets.some((entry) => entry.target === 'backend')) {
    liveLinks.push({ title: 'API', url: api });
  }
  if (liveLinks.length > 0) {
    links.Live = liveLinks;
  }

  return links;
}

/** A message of the extension as it sent it, or null for one that is no JSON. */
function answerOf(data) {
  try {
    return JSON.parse(data.toString());
  } catch {
    return null;
  }
}

/**
 * Send one message to the extension and wait for its answer, `{ success, error? }`.
 *
 * @param {object} message - What the extension takes
 * @param {object} options
 * @param {number} options.port - The port it connects to
 * @param {number} options.timeoutMs - How long it has to connect and answer
 * @returns {Promise<void>}
 * @throws {Error} The extension's own refusal, no answer, NOT_CONNECTED, or the server's error
 */
function sendToExtension(message, { port, timeoutMs }) {
  return new Promise((resolve, reject) => {
    // Loopback only: the extension connects from this machine, and binding all
    // interfaces would expose the sync socket to the LAN for its lifetime
    const wss = new WebSocketServer({ host: '127.0.0.1', port });
    let connected = false;
    let settled = false;

    const settle = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);

      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close(() => (error ? reject(error) : resolve()));
    };

    const unanswered = () => settle(new Error('the extension did not answer'));

    const timeout = setTimeout(() => {
      if (connected) unanswered();
      else settle(errorWithCode('the extension did not connect', NOT_CONNECTED));
    }, timeoutMs);

    wss.on('error', settle);

    wss.on('connection', (ws) => {
      connected = true;
      console.log(`      ${chalk.dim('→')} Extension connected, sending the bookmarks...`);

      ws.send(JSON.stringify(message));

      ws.on('message', (data) => {
        // Any message without a `success` is no answer to the sync, so the wait goes on
        const { success, error } = answerOf(data) || {};
        if (success === true) settle();
        if (success === false) settle(new Error(error || 'the extension gave no reason'));
      });

      ws.on('close', unanswered);
    });

    console.log(`      ${chalk.dim('→')} Waiting for the extension on ${chalk.cyan(`ws://localhost:${port}`)}...`);
  });
}

module.exports = async function ensureSync(context) {
  const { brandConfig, targets, options = {} } = context;
  const { env = process.env } = options;

  if (!options.dryRun && !isInteractive({ env })) {
    console.log(chalk.dim('      ⊘ Interactive sessions only: the sync needs a running Chrome with the Omega extension connected'));
    return { output: { sync: { reason: 'non-interactive' } } };
  }

  const { id, url } = brandConfig.brand;
  const name = brandConfig.brand.name || id;
  const firebaseProjectId = brandConfig.cloud?.config?.projectId;
  const links = generateLinks(brandConfig, targets, {
    deployedFunctions: firebaseProjectId && !options.dryRun ? getDeployedFunctions(firebaseProjectId, { env }) : [],
  });

  const port = resolveExtensionPort({ env });
  const waits = {
    [NOT_CONNECTED]: 'the extension is not connected: install the OMEGA Companion from the Chrome Web Store, '
      + 'or load omega-omega/targets/extension/packaged/chrome/raw/ unpacked (chrome://extensions → Load unpacked)',
    EADDRINUSE: `port ${port} is already in use (another manager run or the extension MCP server?)`,
  };

  await change(context, {
    what: `sync ${Object.values(links).flat().length} bookmarks of ${name} to the browser (${Object.keys(links).join(', ')})`,
    write: () => sendToExtension({ type: 'OMEGA_BOOKMARK_SYNC', brand: { id, name, url }, links }, {
      port,
      timeoutMs: Number(env.OMEGA_EXTENSION_TIMEOUT) || CONNECT_TIMEOUT,
    }),
    known: (error) => waits[error.code],
  });
};

module.exports.generateLinks = generateLinks;
