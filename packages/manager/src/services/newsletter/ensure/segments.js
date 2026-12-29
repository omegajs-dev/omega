/**
 * Ensure @omega.js/backend's segments exist on the Beehiiv publication.
 *
 * Beehiiv has NO segment-create API: the read side lists what exists,
 * and creation happens through the dashboard UI. Interactive runs offer
 * to drive that UI via the OMEGA Companion extension (trusted-event
 * browser automation; see lib/segment-automation.js) or to open the
 * dashboard for manual creation, then RE-verify against the API so
 * "created" means Beehiiv says so. Non-interactive and dry runs never
 * mutate: missing segments warn with human-readable conditions.
 */
const chalk = require('chalk').default;
const { emailProviderForRole } = require('@omega.js/config');
const { select } = require('@omega.js/devkit/prompt');
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { segmentsFor } = require('../../../lib/backend-marketing.js');
const { change } = require('../../../lib/change.js');
const { AutomationClient } = require('../../../lib/automation-client.js');
const { segmentsToWrite } = require('../../../lib/ensure-fields.js');
const { formatCondition, automateCreateSegment, MANUAL_CONDITION } = require('../lib/segment-automation.js');
const { canPrompt, finishWith } = require('../../../lib/run-gates.js');

const BEEHIIV_SEGMENTS = segmentsFor(emailProviderForRole('newsletter').id);
const SEGMENTS_URL = 'https://app.beehiiv.com/segments';

/** The @omega.js/backend segments missing from the publication. */
async function listMissing(api, publicationId) {
  const existing = await api.getSegments(publicationId);
  const existingByName = new Set(existing.map((s) => s.name));
  return BEEHIIV_SEGMENTS.filter((s) => !existingByName.has(s.name));
}

/** The warned return that names what is `missing`, for a reason of the caller's or for the lack alone. */
function warnMissing(missing, reason = `${missing.length} segment(s) missing: ${missing.map((s) => s.name).join(', ')}`) {
  return {
    status: 'warned',
    reason,
    output: { segments: { total: BEEHIIV_SEGMENTS.length, missing: missing.map((s) => s.name) } },
  };
}

/**
 * What a segment waits for when a person must act first, nothing for any other failure:
 * the extension went away, or the dashboard has a condition only a person can set.
 *
 * @param {AutomationClient} client
 * @param {Error} error
 * @returns {string|undefined}
 */
function awaits(client, error) {
  if (!client.ws) return 'the extension is not connected';
  // That error carries its steps on lines of their own, and a reason is one line
  return error.code === MANUAL_CONDITION ? error.message.replace(/\s*\n\s*/g, ' ') : undefined;
}

/**
 * Make each missing segment in the dashboard, through the extension.
 *
 * @param {Object} context - Handler context
 * @param {Object[]} missing - The segments to make
 * @returns {Promise<string|undefined>} Why none was tried, when the extension did not connect
 */
async function automateMissing(context, missing) {
  const { beehiivApi: api, serviceData } = context;
  console.log(`      ${chalk.dim('Connecting to extension...')}`);
  const client = new AutomationClient({ env: context.options?.env });

  try {
    const unreached = await client.connect().then(() => undefined, (error) => `${error.message.replace(/\.$/, '')}; ${finishWith('newsletter')}`);
    if (unreached) {
      console.log(`      ${chalk.yellow('⚠')} ${unreached}`);
      return unreached;
    }
    console.log(`      ${chalk.dim('→')} Extension connected`);

    for (const segment of missing) {
      await change(context, {
        what: `create the segment ${segment.display} (${segment.name}) in the dashboard`,
        write: async () => {
          await automateCreateSegment(client, segment);
          // The browser cannot see that Beehiiv refused what it saved
          const unlisted = await listMissing(api, serviceData.publicationId);
          if (unlisted.includes(segment)) throw new Error('Beehiiv does not list it');
        },
        known: (error) => awaits(client, error),
      });
    }
  } finally {
    await client.disconnect();
  }
}

module.exports = async function ensureSegments(context) {
  const { beehiivApi: api, serviceData, options = {} } = context;
  const { env } = options;

  const publicationId = serviceData.publicationId;
  if (!publicationId) {
    console.log(chalk.dim('      ⊘ No publication yet: nothing to verify segments on'));
    return;
  }

  const missing = await listMissing(api, publicationId);

  if (missing.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${BEEHIIV_SEGMENTS.length} segments exist`);
    return;
  }

  console.log(`      ${chalk.yellow('⚠')} ${missing.length} segment(s) missing; Beehiiv has no segment-create API:`);
  for (const segment of missing) {
    const joiner = segment.logic === 'or' ? ' OR ' : ' AND ';
    const criteria = segment.conditions.map((c) => formatCondition(c)).join(joiner);
    console.log(`        ${chalk.dim('•')} ${chalk.cyan(segment.display)} ${chalk.dim(`(${segment.name})`)}`);
    console.log(`          ${chalk.dim('→')} ${criteria}`);
  }

  const ready = segmentsToWrite(context, missing);
  if (ready.length === 0) {
    return warnMissing(missing);
  }

  // Headless/dry runs stop at the instructions (build them at SEGMENTS_URL)
  if (!canPrompt(options)) {
    console.log(`        ${chalk.dim(`→ Build them at ${SEGMENTS_URL}`)}`);
    return warnMissing(missing);
  }

  const action = await select({
    message: 'Create missing segments?',
    choices: [
      { name: 'Automate via extension', value: 'automate' },
      { name: 'Open dashboard (manual)', value: 'manual' },
      { name: 'Skip', value: 'skip' },
    ],
    default: 'automate',
    yes: 'automate',
    env,
  });

  if (action === 'skip') {
    return warnMissing(missing);
  }

  if (action === 'manual') {
    await openBrowserAndPoll({
      url: SEGMENTS_URL,
      label: 'the Beehiiv segments page',
      promptMessage: `Create ${ready.length} missing segment(s) in Beehiiv`,
      waitMessage: 'Press ENTER when done',
      manualOnly: true,
      env,
    });
  } else {
    // Automate via extension: open the dashboard first so the user can
    // select the right publication before the automation drives the UI
    await openBrowserAndPoll({
      url: SEGMENTS_URL,
      label: 'the Beehiiv segments page',
      promptMessage: 'Select the correct publication in Beehiiv, then confirm to start automation',
      waitMessage: 'Press ENTER when ready',
      manualOnly: true,
      env,
    });

    const unreached = await automateMissing(context, ready);
    if (unreached) {
      return warnMissing(missing, unreached);
    }
  }

  // Re-verify: "created" is what Beehiiv reports, not what the automation
  // believes it did
  const remaining = await listMissing(api, publicationId);

  if (remaining.length === 0) {
    console.log(`      ${chalk.green('✓')} All ${BEEHIIV_SEGMENTS.length} segments exist`);
    return;
  }

  const reason = `${remaining.length} segment(s) still missing: ${remaining.map((s) => s.name).join(', ')}; ${finishWith('newsletter')}`;
  console.log(`      ${chalk.yellow('⚠')} ${reason}`);
  return warnMissing(remaining, reason);
};
