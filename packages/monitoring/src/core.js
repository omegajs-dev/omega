/**
 * core: the ONE place error-reporting policy lives: config resolution, the release tag,
 * the user scrub and the browser bundle filter. The policy: docs/shared/monitoring.md.
 *
 * Pure functions, zero runtime assumptions: no SDK, no `process`, no DOM. The browser
 * bundle imports this file, so an env read here would be a ReferenceError on a web page:
 * every environment signal is passed IN as a gate, and `env.js` is the Node/Electron side
 * of that seam. Nothing here can turn reporting ON: it only says whether a host SHOULD
 * boot an SDK.
 */

const DEFAULTS = {
  dsn:              '',
  environment:      null,   // null = the host's gate decides (production / development)
  sampleRate:       1,      // error events kept, 0..1 — the sampling knob (Sentry-native)
  tracesSampleRate: 0.1,
  // Browser only: the share of visits recorded, and of visits with an error. One in a hundred
  // on purpose, for every brand; 0 turns it off
  replaysSessionSampleRate: 0.01,
  replaysOnErrorSampleRate: 0.01,
  attachScreenshot: false,
  scrubEmail:       true,   // PII off by default — set false to opt IN to emails
  // Browser only: the URL fragments that identify OUR bundles. Both @omega.js/web
  // and @omega.js/extension serve every framework bundle (the client runtime
  // included) out of `/assets/js/`, so one default covers both surfaces.
  bundlePatterns:   ['/assets/js/'],
};

// A resolved-but-off result. `options` still comes back so a caller can log what
// it read.
function disabled(options, reason) {
  return { shouldEnable: false, options, reason };
}

/**
 * The Sentry settings inside a `monitoring` role section. The role level
 * carries only `enabled`; every SDK-facing key hangs off the provider, so this
 * is the one place that knows the nesting. `{ sentry: false }` (deliberately
 * disabled) and a missing block both resolve to nothing — no dsn, no boot.
 *
 * @param {object} [section] - the `monitoring` config block (target-resolved)
 * @returns {object} the provider's settings, or {} when there are none
 */
function providerOptions(section) {
  const settings = section && section.providers && section.providers.sentry;
  return settings && typeof settings === 'object' ? settings : {};
}

/**
 * Resolve the runtime config and decide whether reporting should boot. DSN presence is
 * the enable signal, and the gates can still refuse.
 *
 * @param {object} section - the `monitoring` config block (target-resolved)
 * @param {object} [gates] - the host's environment signals
 * @param {boolean} [gates.killed] - a kill switch tripped (env var, test runner)
 * @param {string} [gates.killedReason] - what tripped it, for the log line
 * @param {boolean} [gates.isProduction] - this run ships telemetry
 * @param {boolean} [gates.allowInDev] - report anyway outside production
 * @returns {{ shouldEnable: boolean, options: object, reason: string|null }}
 */
function resolveConfig(section, gates) {
  gates = gates || {};

  const options = { ...DEFAULTS, ...providerOptions(section) };

  if (gates.killed) {
    return disabled(options, gates.killedReason || 'disabled by the host');
  }
  if (!options.dsn) {
    return disabled(options, 'no dsn set');
  }
  // `gates.forceHint` is how a host with a force switch says to use it; a page has none
  if (!gates.isProduction && !gates.allowInDev) {
    return disabled(options, gates.forceHint ? `not a production run (${gates.forceHint})` : 'not a production run');
  }

  if (!options.environment) {
    options.environment = gates.isProduction ? 'production' : 'development';
  }

  return { shouldEnable: true, options, reason: null };
}

/**
 * Normalize a @omega.js/client / firebase / admin user into the minimal shape
 * the SDK wants. The email is PII: it rides ONLY when the host explicitly opts
 * in with `monitoring.providers.sentry.scrubEmail: false`.
 *
 * @param {object} user - a user-ish object carrying uid/id and maybe email
 * @param {object} [options] - the resolved monitoring options
 * @returns {object|null} { id, email? } — null when there is nothing safe to send
 */
function normalizeUser(user, options) {
  if (!user) return null;

  const scrubEmail = (options || {}).scrubEmail !== false;
  const out = {};

  if (user.uid)     out.id = user.uid;
  else if (user.id) out.id = user.id;
  if (user.email && !scrubEmail) out.email = user.email;

  return Object.keys(out).length === 0 ? null : out;
}

/**
 * Build the release tag from the host's own version identity. ONE format on every target,
 * `<brand.id>@<version>`, because a Sentry release is comparable across surfaces only when
 * they spell it the same way. Never a bare version as a fallback: no id, no tag.
 *
 * @param {object} identity - { id, version }
 * @returns {string|undefined} the tag, or undefined when either half is missing
 */
function releaseTag(identity) {
  const { id, version } = identity || {};
  if (!id || !version) return undefined;
  return `${id}@${version}`;
}

/**
 * Every stack-frame filename an event carries (exception frames first, then the
 * threads a hung-renderer report uses).
 */
function eventFrameFilenames(event) {
  const values = [
    ...((event && event.exception && event.exception.values) || []),
    ...((event && event.threads && event.threads.values) || []),
  ];

  return values.flatMap((value) => ((value.stacktrace && value.stacktrace.frames) || [])
    .map((frame) => frame.filename || frame.abs_path || '')
    .filter(Boolean));
}

/**
 * The client-side doctrine gate: a browser event reports ONLY when our
 * own framework code is on its stack.
 *
 * An event with no matching frame is DROPPED, and that includes an event with no
 * frames at all — a cross-origin `Script error.` is exactly the third-party noise
 * this exists to kill. Deliberate `omega.sentry().captureException(...)` calls
 * are unaffected: they are thrown from page bundles, which ARE our bundles.
 *
 * @param {string[]} [patterns] - URL fragments identifying our bundles
 * @returns {(event: object) => boolean} true when the event may report
 */
function createBundleFilter(patterns) {
  const fragments = (patterns || DEFAULTS.bundlePatterns).filter(Boolean);

  return function isFrameworkEvent(event) {
    const filenames = eventFrameFilenames(event);
    return filenames.some((filename) => fragments.some((fragment) => filename.includes(fragment)));
  };
}

/**
 * An event without some of its request's headers. The SDK copies a request as it arrives, so
 * the host names the headers no report may hold.
 *
 * @param {object} event - the SDK's event, an error's or a trace's
 * @param {string[]} names - the headers, in any case
 * @returns {object} the event itself when it tells of no request, else a copy without them
 */
function withoutHeaders(event, names) {
  if (!event.request) return event;

  const hidden = new Set(names.map((name) => name.toLowerCase()));
  const request = { ...event.request };

  if (request.headers) {
    request.headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !hidden.has(name.toLowerCase())));
  }

  // The SDK reads the cookies apart too, and keeps them beside the headers
  if (hidden.has('cookie')) {
    delete request.cookies;
  }

  return { ...event, request };
}

module.exports = {
  DEFAULTS,
  providerOptions,
  resolveConfig,
  normalizeUser,
  releaseTag,
  eventFrameFilenames,
  createBundleFilter,
  withoutHeaders,
};
