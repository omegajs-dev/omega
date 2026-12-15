/**
 * The marketing campaigns cron's tuning, its campaign types, its generator table, its
 * push send, its write stamp and its error text (events/cron/frequent/marketing-campaigns.js),
 * one home for the job and its tests; the email queue job takes its lease, the admin
 * routes their types, push send and stamp, the recurring campaigns their stamp, and the
 * MCP tools its types from here too. It
 * lives outside the schedule's folder, whose every file the cron runner runs as a job.
 */
const notification = require('../../../libraries/notification.js');

// The campaign types a send handles; any other is failed, never sent
const CAMPAIGN_TYPES = ['email', 'push'];

// How long a claim is honored before the campaign or queued email of a crashed or
// timed-out run is recovered. Must comfortably exceed the function timeout so an
// in-flight run is never recovered out from under itself.
const PROCESSING_LEASE_SECONDS = 30 * 60;

// How many times a generator campaign may yield nothing before its occurrence
// is skipped (recurring) or the campaign is failed (one-off). At the 10-minute
// cron cadence this is ~6 hours of retries.
const GENERATOR_MAX_ATTEMPTS = 36;

/**
 * The content generators a generator campaign may name, keyed by name.
 * Required at call time, so each run reads the copy the require cache holds
 * then; an `import()` from the job would hold its first copy for the process.
 * @returns {Object<string, object>} Each generator's module.
 */
function loadGenerators() {
  return {
    newsletter: require('../../../libraries/email/generators/newsletter.js'),
  };
}

/**
 * The error a campaign stores when its run wrote `sendStartedAt` and died before its
 * result was stored: the send may have gone out, so it is never repeated by itself.
 * @param {number} sendStartedAt - The UNIX second the send started
 * @returns {string} The message, for the campaign's `error` and the log.
 */
function unconfirmedSendError(sendStartedAt) {
  return `The send started at ${new Date(sendStartedAt * 1000).toISOString()} and its result was never stored, so it may have gone out. Check the provider before sending it again.`;
}

/**
 * Send a push campaign to its subscribers: the campaign's name is the title, its
 * subject (else body) the text, and the icon and click target fall back to the brand.
 * A test campaign reaches only the admin who sent it.
 * @param {object} ctx - The run's or request's ctx
 * @param {object} omega - The instance, for the brand config
 * @param {object} settings - The campaign's settings
 * @returns {Promise<{push: object}>} The provider results, keyed `push`.
 */
async function sendPushCampaign(ctx, omega, settings) {
  const filters = settings.test
    ? { owner: settings._testUid || null, ...settings.filters }
    : (settings.filters || {});

  return {
    push: await notification.send(ctx, {
      title: settings.name,
      body: settings.subject || settings.body,
      icon: settings.icon || omega.config.brand?.images?.brandmark,
      clickAction: settings.clickAction || omega.config.brand?.url,
      filters,
    }),
  };
}

/**
 * The metadata stamp of a campaign write: now, as an ISO string and a UNIX second.
 * @returns {{timestamp: string, timestampUNIX: number}}
 */
function stamp() {
  return {
    timestamp: new Date().toISOString(),
    timestampUNIX: Math.round(Date.now() / 1000),
  };
}

module.exports = {
  PROCESSING_LEASE_SECONDS,
  GENERATOR_MAX_ATTEMPTS,
  CAMPAIGN_TYPES,
  loadGenerators,
  unconfirmedSendError,
  sendPushCampaign,
  stamp,
};
