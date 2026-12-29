/**
 * Ensure the OAuth consent screen (IAP brand) exists. No OAuth clients here:
 * IAP-created ones are locked, and Firebase creates its own.
 *
 * Google only accepts a supportEmail the AUTHORIZING USER owns; anything else is
 * "Request contains an invalid argument".
 *
 * The AUDIENCE has NO API write, and Internal locks out every Gmail account, so
 * a terminal run STOPS on it and polls until the console switch flips. Branding
 * has no API either, so the run names it as a manual step
 * (docs/manager/cloud.md § The consent screen's audience).
 */
const chalk = require('chalk').default;
const { targetViews } = require('@omega.js/config/env-when');
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { change, firstLine } = require('../../../lib/change.js');
const { canPrompt, dryRunPlan, finishWith } = require('../../../lib/run-gates.js');
const { confirmSetup, readTriState } = require('../../../lib/config-flow.js');
const { googleTokenStorePath } = require('../../../lib/google-auth.js');
const { projectSignInProviders } = require('../../../lib/sign-in-providers.js');
const { alreadyThere } = require('../lib/refusals.js');

// Where the gate's disable outcome lands the tri-state `false`.
// The AUDIENCE opts out on its own — a brand that accepts an org-only sign-in
// still wants every other cloud operation, so this is never cloud.enabled.
const AUDIENCE_PATH = 'cloud.consentAudience';

// The step-aside reason the run summary's warned breakdown reads
const INTERNAL_REASON = `consent audience is Internal: Google sign-in fails outside the org; once it is External, ${finishWith('cloud')}`;

// The console flip is a handful of clicks — poll faster than the 10s default
const AUDIENCE_POLL_MS = 5000;

/** The console page that owns the audience switch (the only path there is). */
function audienceUrl(projectId) {
  return `https://console.cloud.google.com/auth/audience?project=${projectId}`;
}

/**
 * Name the consent screen's BRANDING page as a manual step.
 *
 * The logo, the home/privacy/terms links and the authorized domains have no
 * API at all — so the walk cannot reconcile them, and by the automation ruling
 * what cannot be automated gets NAMED instead of going unmentioned.
 * The one-line checklist is the part that decides whether it is safe to touch
 * the page mid-launch: a logo upload is the only entry that costs anything.
 *
 * @param {string} projectId - The GCP project the consent screen belongs to.
 */
function logBrandingManualStep(projectId) {
  console.log(`      ${chalk.dim('→')} Branding is manual (no API): ${chalk.cyan(`https://console.cloud.google.com/auth/branding?project=${projectId}`)}`);
  console.log(`      ${chalk.dim('→')} ${chalk.dim("Links + authorized domains are safe anytime; a LOGO upload starts Google's verification review for External apps")}`);
}

/**
 * Read the audience off the brand; Internal is a stopper, not a write. The gate's
 * Yes polls the brand read until `orgInternalOnly` flips, Skip warns and asks
 * again next run, and Disable lands `cloud.consentAudience: false` for good.
 *
 * @param {object} context - The handler context (firebaseApi, brandConfig,
 *   brandRoot, projectId, options).
 * @param {object} brand - The IAP brand resource just read or created.
 * @returns {Promise<{audience: string, status?: string, reason?: string}>} The resulting audience.
 */
async function ensureExternalAudience(context, brand) {
  const { firebaseApi: api, brandConfig, projectId, options = {} } = context;

  if (brand.orgInternalOnly !== true) {
    console.log(`      ${chalk.green('✓')} Consent audience: ${chalk.cyan('External')}`);
    return { audience: 'External' };
  }

  // Recorded opt-out: the brand said Internal is fine, so never ask,
  // never warn again, just say why nothing happened
  if (readTriState(brandConfig, AUDIENCE_PATH).optedOut) {
    console.log(`      ${chalk.dim(`⊘ Consent audience: Internal (${AUDIENCE_PATH}: false; delete the line in omega.json5 to be asked again)`)}`);
    return { audience: 'Internal' };
  }

  // The audience locks out only somebody Google asks: to sign in, or to connect their account.
  // A website, and the backend behind a connection, can each say otherwise than the brand
  const connects = ['web', 'backend'].flatMap((type) => targetViews(brandConfig, type)).some((view) => view.connections?.google?.enabled);
  if (!projectSignInProviders(brandConfig).google.enabled && !connects) {
    console.log(`      ${chalk.dim('⊘ Consent audience: Internal (this brand sends nobody to Google)')}`);
    return { audience: 'Internal' };
  }

  if (options.dryRun) {
    dryRunPlan('stop for the Internal → External consent-audience flip in the console');
    return { audience: 'Internal' };
  }

  const url = audienceUrl(projectId);

  if (canPrompt(options)) {
    const action = await confirmSetup(context, {
      label: 'Consent audience (External)',
      instructions: [
        `${chalk.cyan(projectId)}'s consent screen is Internal: every Gmail account gets Error 403: org_internal`,
        'Google has no API for the flip: the console switch is the only path there is',
      ],
      disablePath: AUDIENCE_PATH,
    });

    // Disable landed `false` (and said so) — this run is done with the audience
    if (action === 'disable') {
      return { audience: 'Internal' };
    }

    if (action === 'yes') {
      const result = await openBrowserAndPoll({
        url,
        label: 'the consent audience page',
        promptMessage: `Switch ${chalk.cyan(projectId)}'s audience to External (Audience → Publish app).`,
        waitMessage: 'Waiting for the consent audience to flip to External',
        check: async () => {
          // A look that failed says nothing of the audience: ask again
          const [fresh] = await api.listBrands(projectId).catch(() => []);
          return fresh && fresh.orgInternalOnly !== true ? { done: true, result: fresh } : { done: false };
        },
        intervalMs: AUDIENCE_POLL_MS,
        env: options.env,
      });

      if (result.success) {
        console.log(`      ${chalk.green('✓')} Consent audience: ${chalk.cyan('External')}`);
        return { audience: 'External' };
      }
    }
  }

  console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(projectId)}'s consent audience is Internal: Google sign-in fails outside the org`);
  console.log(`      ${chalk.dim('→')} Switch it to External: ${chalk.cyan(url)}`);
  console.log(`      ${chalk.dim('→')} Then ${finishWith('cloud')}`);
  return { audience: 'Internal', status: 'warned', reason: INTERNAL_REASON };
}

/**
 * Reconcile a brand's audience and report the screen as it stands.
 *
 * @param {object} context - The handler context.
 * @param {object} brand - The IAP brand resource just read or created.
 * @returns {Promise<object>} The handler return ({ status?, state }).
 */
async function reportBrand(context, brand) {
  const audience = await ensureExternalAudience(context, brand);

  logBrandingManualStep(context.projectId);

  return {
    ...(audience.status ? { status: audience.status, reason: audience.reason } : {}),
    state: {
      oauthConsent: {
        brandName: brand.name,
        applicationTitle: brand.applicationTitle,
        supportEmail: brand.supportEmail,
        audience: audience.audience,
      },
    },
  };
}

module.exports = async function ensureOAuthConsent(context) {
  const { firebaseApi: api, brandConfig, projectId, options = {} } = context;
  const brandName = brandConfig.brand?.name;

  // === READ ===
  const existingBrands = await api.listBrands(projectId);

  if (existingBrands.length > 0) {
    console.log(`      ${chalk.green('✓')} OAuth consent screen exists`);

    return reportBrand(context, existingBrands[0]);
  }

  // A dry run asks nobody who is signed in
  const supportEmail = brandConfig.cloud?.supportEmail
    || (options.dryRun ? "the authorizing user's email" : await api.getAuthenticatedEmail());

  if (!supportEmail) {
    console.log(`      ${chalk.yellow('⚠')} No usable support email: Google only accepts one the authorizing user OWNS`);
    console.log(`      ${chalk.dim('→')} Re-auth to grant the email scope (delete ${googleTokenStorePath(context)} and rerun), or set cloud.supportEmail to a Google Group you own`);
    return { status: 'warned', reason: 'no ownable support email: re-auth for the email scope or set cloud.supportEmail', output: { oauthConsent: { note: 'no ownable supportEmail available' } } };
  }

  // === CHANGE === Google makes one only in a project of an organization, and answers any
  // other with 400 "Project must belong to an organization"
  const made = await change(context, {
    what: `create the OAuth consent screen (${brandName}, ${supportEmail})`,
    write: () => api.createBrand(projectId, brandName, supportEmail),
    known: (error) => alreadyThere(error)
      || (firstLine(error).includes('must belong to an organization')
        ? `${projectId} belongs to no organization, so the consent screen is made in the console`
        : undefined),
    help: `Create it by hand: ${chalk.cyan(`https://console.cloud.google.com/apis/credentials/consent?project=${projectId}`)}`,
  });
  if (!made) return;

  // One that was there already is one the list above missed: read back, so this run still
  // reconciles its audience. A new one is born Internal, and takes the same stopper
  const [brand] = made.answer
    ? [{ applicationTitle: brandName, supportEmail, ...made.answer }]
    : await api.listBrands(projectId);
  if (!brand) return;

  return reportBrand(context, brand);
};
