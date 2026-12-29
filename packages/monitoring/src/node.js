/**
 * node: the server-side entry. @omega.js/backend's Cloud Functions
 * process boots reporting through here.
 *
 * Server errors ALWAYS report: routes, cron, and event triggers are our code by
 * definition, so there is no bundle filter on this side — the capture SEAMS
 * decide (RouteContext.report()'s 5xx rule, the event-trigger catch). What this
 * file owns is the boot: resolve, guard, init, hand back the SDK.
 *
 * The SDK is required ONLY when the resolved config says to report, so a brand
 * with no `monitoring.providers.sentry.dsn` never loads @sentry/node at all.
 */

const { isIP } = require('node:net');
const { mapStrings } = require('@omega.js/config/map-strings');
const { resolveConfig, releaseTag, normalizeUser, withoutHeaders } = require('./core.js');
const { readGates } = require('./env.js');
const { withoutQueries } = require('./addresses.js');
const { createLogger } = require('./logger.js');

const logger = createLogger('node');

// Where an event can name a person's IP address in a text: the error's own words, the last
// lines the process printed, and what the SDK notes of the request
const TEXTS = ['message', 'exception', 'breadcrumbs'];

// What can be an IP address: no letter or digit stands right at either end of it. The four
// numbers behind a product's name (`Chrome/143.0.0.0`) are its version
const IPV4 = /(?<![a-z\d.]|\b[A-Z]\w*\/)\d{1,3}(?:\.\d{1,3}){3}(?!\.?[a-z\d])/g;
const IPV6 = /(?<![a-z\d])[\da-f]*(?::[\da-f]*){2,}(?![a-z\d])/gi;

/** A text with `***` for each IP address in it, one between two colons too. */
function hideAddresses(text) {
  return text
    .replace(IPV4, (part) => (isIP(part) ? '***' : part))
    .replace(IPV6, (part) => {
      const [, before, address, after] = /^((?::(?!:))?)(.*?)((?:(?<!:):)?)$/.exec(part);

      return isIP(address) ? `${before}***${after}` : part;
    });
}

/**
 * An event as it may leave: without the private headers, and with no IP address in a text.
 * @param {object} event - the SDK's event, an error's or a trace's
 * @param {string[]} privateHeaders - the headers no report may hold
 * @returns {object} a copy
 */
function withoutPrivate(event, privateHeaders) {
  const { contexts, ...bare } = withoutHeaders(event, privateHeaders);
  const texts = TEXTS.filter((name) => bare[name]).map((name) => [name, mapStrings(bare[name], hideAddresses)]);
  const trace = contexts?.trace && { ...contexts.trace, data: mapStrings(contexts.trace.data, hideAddresses) };

  return { ...bare, ...Object.fromEntries(texts), ...(contexts && { contexts: { ...contexts, ...(trace && { trace }) } }) };
}

/**
 * Boot the node SDK.
 * @param {object} options
 * @param {object} options.config - the omega.json5 `monitoring` section
 * @param {object} [options.release] - { id, version } — the host's version identity
 * @param {boolean} [options.isProduction] - the host's runtime production signal
 * @param {boolean} [options.allowInDev] - report from a non-production run anyway
 * @param {() => object} [options.tags] - per-event tags, read at capture time
 * @param {string[]} [options.privateHeaders] - the request headers no report may hold
 * @param {object} [options.env] - the env object the gates read (default `process.env`)
 * @returns {object|null} the @sentry/node module when reporting is live, else null
 */
function initialize(options) {
  options = options || {};

  // The gates are asked with the host's SIGNALS, never with the whole options blob:
  // `options.config` is the MONITORING section, whose own `environment` key is the sentry
  // tag, and it must never be able to answer the process's environment question.
  const gates = readGates({ isProduction: options.isProduction, allowInDev: options.allowInDev }, { env: options.env });
  const { shouldEnable, options: resolved, reason } = resolveConfig(options.config, gates);
  if (!shouldEnable) {
    logger.log(`disabled — ${reason}`);
    return null;
  }

  let Sentry;
  try {
    Sentry = require('@sentry/node');
  } catch (e) {
    logger.warn(`@sentry/node is not installed — reporting disabled. (${e.message})`);
    return null;
  }

  const release = releaseTag(options.release);
  const readTags = typeof options.tags === 'function' ? options.tags : null;
  const { privateHeaders = [] } = options;

  Sentry.init({
    dsn:              resolved.dsn,
    release,
    environment:      resolved.environment,
    sampleRate:       resolved.sampleRate,
    tracesSampleRate: resolved.tracesSampleRate,
    beforeSend(event) {
      // Tags are read HERE, not at init: a Cloud Functions process serves many
      // invocations, so the function name/type belong to the event, not the boot.
      if (readTags) {
        event.tags = { ...event.tags, ...readTags() };
      }
      return withoutPrivate(event, privateHeaders);
    },
    // A trace carries the same copy of the request, and never passes beforeSend
    beforeSendTransaction: (event) => withoutQueries(withoutPrivate(event, privateHeaders)),
  });

  logger.log(`initialized — env=${resolved.environment} release=${release}`);

  return Sentry;
}

module.exports = { initialize, normalizeUser, releaseTag };
