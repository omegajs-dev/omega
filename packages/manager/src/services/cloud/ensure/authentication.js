/**
 * Ensure Firebase Authentication is configured, each setting diffed via the
 * Identity Toolkit API, plus Google sign-in while a website of the brand has it on.
 * The other sign-in providers are set up by hand: one line names each that is on.
 *
 * Google sign-in's OAuth client CANNOT be created programmatically, so a run in a
 * terminal waits while a person turns it on in the console, and any other warns. Its
 * redirect URIs have no API either: a one-time confirm lands at
 * `cloud.oauthRedirectsConfigured`, since nothing can re-check it. The client's
 * credentials stay at Google: nothing here saves them.
 */
const chalk = require('chalk').default;
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { confirm, pressEnterToOpen } = require('@omega.js/devkit/prompt');
const { change } = require('../../../lib/change.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { canPrompt, finishWith } = require('../../../lib/run-gates.js');
const { projectSignInProviders } = require('../../../lib/sign-in-providers.js');
const { alreadyThere, needsBlaze } = require('../lib/refusals.js');

const OAUTH_REDIRECTS_PATH = 'cloud.oauthRedirectsConfigured';

/** Whether Google sign-in is on with an OAuth client of its own. */
const isSetUp = (config) => Boolean(config?.enabled && config.clientId && config.clientSecret);

/**
 * Open the console page Google sign-in is turned on at, and wait for the person who does.
 *
 * @param {object} context - Handler context
 * @param {string} url - The console page
 * @returns {Promise<object|null>} The sign-in's config once it is on, null when the wait was skipped
 */
async function waitForGoogleSignIn({ firebaseApi: api, projectId, options = {} }, url) {
  const { result = null } = await openBrowserAndPoll({
    url,
    label: 'the sign-in providers page',
    promptMessage: 'Google sign-in needs a one-time setup by hand: enable "Google", pick a support email, Save.',
    waitMessage: 'Waiting for Google sign-in to be turned on',
    check: async () => {
      // A look that failed says nothing of the sign-in: ask again
      const config = await api.getIdpConfig(projectId, 'google.com').catch(() => null);
      return isSetUp(config) ? { done: true, result: config } : { done: false };
    },
    intervalMs: 5000,
    indent: '      ',
    env: options.env,
  });

  return result;
}

module.exports = async function ensureAuthentication(context) {
  const { firebaseApi: api, brandConfig, projectId, domain, options = {} } = context;
  const firebaseAuthUrl = `https://console.firebase.google.com/project/${projectId}/authentication/providers`;

  // What warned, by name: the run summary prints these as the
  // operation's reason
  const warnings = [];
  let needsInteractive = null; // Set when a step steps aside for lack of a TTY

  // === Identity Platform (upgrade only when the config GET says it's absent) ===
  let config = await api.getIdentityConfig(projectId);
  // A dry run that would turn it on: nothing in it can be read, so each setting is planned
  let planned = false;

  if (!config) {
    const made = await change(context, {
      what: 'enable Identity Platform',
      write: () => api.initializeIdentityPlatform(projectId),
      known: (error) => alreadyThere(error) || needsBlaze(error),
      help: `Enable it by hand: ${chalk.cyan(firebaseAuthUrl)}`,
    });
    if (!made && !options.dryRun) return;

    planned = !made;
    config = planned ? {} : await api.getIdentityConfig(projectId);
    if (!config) {
      console.log(`      ${chalk.yellow('⚠')} Could not get Identity Platform config`);
      console.log(`      ${chalk.dim('→')} Enable Identity Platform in the Firebase Console, then rerun`);
      return { status: 'warned', reason: 'no Identity Platform config: enable it in the Firebase Console', output: { authentication: { error: 'no identity config' } } };
    }
  } else {
    console.log(`      ${chalk.green('✓')} Identity Platform enabled`);
  }

  // Helper: one identity-config slice, patched when it differs, by its top keys or by the nested
  // `fields` named. Answers whether it is in place
  const patchConfig = async (label, needsUpdate, payload, fields) => {
    if (!needsUpdate) {
      console.log(`      ${chalk.green('✓')} ${label} already configured`);
      return true;
    }
    const made = await change(context, {
      what: `configure ${label}`,
      write: () => api.updateIdentityConfig(projectId, payload, fields),
      known: needsBlaze,
    });
    return Boolean(made);
  };

  // === Email/password sign-in ===
  const signInConfig = config.signIn || {};
  const emailOn = await patchConfig('Email/password sign-in', !signInConfig.email?.enabled, {
    signIn: {
      ...signInConfig,
      email: { enabled: true, passwordRequired: true },
    },
  });
  const enabled = emailOn ? ['email'] : [];

  // === Email privacy (prevents email-enumeration attacks) ===
  await patchConfig('Email privacy', !config.emailPrivacyConfig?.enableImprovedEmailPrivacy, {
    emailPrivacyConfig: { enableImprovedEmailPrivacy: true },
  });

  // === Google's own delete (off: a page deletes through the backend, which checks the plan first) ===
  // Only this field is written: `client` holds the switch of Google's own sign-up too
  await patchConfig('Account deletion by the backend alone', config.client?.permissions?.disabledUserDeletion !== true, {
    client: { permissions: { disabledUserDeletion: true } },
  }, ['client.permissions.disabledUserDeletion']);

  // === Auto-delete anonymous users (30 days) ===
  await patchConfig('Anonymous-user auto-delete', !config.autodeleteAnonymousUsers, {
    autodeleteAnonymousUsers: true,
  });

  // === Password policy (8–128 chars, enforced) ===
  const currentPolicy = config.passwordPolicyConfig || {};
  const currentConstraints = currentPolicy.passwordPolicyVersions?.[0]?.customStrengthOptions || {};
  const policyDrifted = currentPolicy.passwordPolicyEnforcementState !== 'ENFORCE'
    || currentPolicy.forceUpgradeOnSignin !== false
    || currentConstraints.minPasswordLength !== 8
    || currentConstraints.maxPasswordLength !== 128;
  await patchConfig('Password policy', policyDrifted, {
    passwordPolicyConfig: {
      passwordPolicyEnforcementState: 'ENFORCE',
      forceUpgradeOnSignin: false,
      passwordPolicyVersions: [{
        customStrengthOptions: {
          minPasswordLength: 8,
          maxPasswordLength: 128,
        },
      }],
    },
  });

  // === Google sign-in: a brand with it off leaves the project's alone, since another brand may share it ===
  const { google, ...others } = projectSignInProviders(brandConfig);
  const googleOn = google.enabled;
  let googleConfig = googleOn && !planned ? await api.getIdpConfig(projectId, 'google.com') : null;
  if (googleOn && !googleConfig?.enabled && canPrompt(options)) {
    googleConfig = await waitForGoogleSignIn(context, firebaseAuthUrl);
  }
  let googleClientId = null;

  // OAuth client IDs start with the project number: a mismatch means the
  // wrong project's credentials got attached
  const projectNumber = googleOn ? await api.getProjectNumber(projectId) : null;

  if (!googleOn) {
    console.log(`      ${chalk.dim('⊘ Google sign-in is off (auth.providers.google)')}`);
  } else if (isSetUp(googleConfig)) {
    const clientProjectNumber = googleConfig.clientId.split('-')[0];

    if (clientProjectNumber !== projectNumber) {
      console.log(`      ${chalk.yellow('⚠')} Google sign-in has the WRONG OAuth client (project ${clientProjectNumber}, expected ${projectNumber})`);
      console.log(`      ${chalk.dim('→')} Delete Google sign-in in the Firebase Console and re-enable it: ${chalk.cyan(firebaseAuthUrl)}`);
      warnings.push('Google sign-in has the wrong OAuth client');
    } else {
      console.log(`      ${chalk.green('✓')} Google sign-in enabled`);
      enabled.push('google');
      googleClientId = googleConfig.clientId;
    }
  } else if (googleConfig?.enabled) {
    console.log(`      ${chalk.yellow('⚠')} Google sign-in enabled but OAuth credentials missing (corrupted config)`);
    console.log(`      ${chalk.dim('→')} Delete Google sign-in and re-enable it: ${chalk.cyan(firebaseAuthUrl)}`);
    warnings.push('Google sign-in is missing its OAuth credentials');
  } else {
    // No API to create the OAuth client: a person enables it in the console
    console.log(`      ${chalk.yellow('⚠')} Google sign-in not enabled: requires one-time manual setup`);
    console.log(`      ${chalk.dim('→')} Enable "Google", pick a support email, Save: ${chalk.cyan(firebaseAuthUrl)}`);
    console.log(`      ${chalk.dim('→')} Then ${finishWith('cloud')}`);
    warnings.push(`Google sign-in not enabled: one-time manual setup; ${finishWith('cloud')}`);
  }

  // === The other providers: each needs an app at the provider, so a page can show one nobody has set up ===
  const byHand = Object.values(others).filter((provider) => provider.enabled).map(({ name, id }) => `${name} (${id})`);
  if (byHand.length > 0) {
    console.log(`      ${chalk.dim('→')} Sign-in with ${byHand.join(', ')} is set up by hand in the Firebase console: ${chalk.cyan(firebaseAuthUrl)}`);
  }

  // === OAuth client redirect URIs (no API — instructions + confirm until done) ===
  let oauthRedirectsConfigured = brandConfig.cloud?.oauthRedirectsConfigured === true;
  if (googleClientId && !oauthRedirectsConfigured) {
    const gcpCredentialsUrl = `https://console.cloud.google.com/apis/credentials/oauthclient/${googleClientId}?project=${projectId}`;
    const authorizedOrigins = [
      'https://localhost',
      'https://localhost:5000',
      `https://${projectId}.firebaseapp.com`,
      `https://${domain}`,
    ];
    const redirectUris = [
      `https://${projectId}.firebaseapp.com/__/auth/handler`,
      'https://localhost:5000/__/auth/handler',
      `https://${domain}/__/auth/handler`,
    ];
    console.log(`      ${chalk.yellow('⚠')} OAuth client redirect URIs need one-time manual configuration`);
    console.log(`      ${chalk.dim('→')} Authorized origins:`);
    for (const origin of authorizedOrigins) {
      console.log(`        ${chalk.cyan(origin)}`);
    }
    console.log(`      ${chalk.dim('→')} Redirect URIs:`);
    for (const uri of redirectUris) {
      console.log(`        ${chalk.cyan(uri)}`);
    }

    if (canPrompt(options)) {
      await pressEnterToOpen(gcpCredentialsUrl, 'the OAuth client settings', { env: options.env });
      const done = await confirm({ message: 'Origins + redirect URIs configured in the OAuth client?', default: false, doneByHand: true, env: options.env });
      if (done) {
        oauthRedirectsConfigured = true;
        writeBrandConfig(context, { [OAUTH_REDIRECTS_PATH]: true });
        console.log(`      ${chalk.green('✓')} OAuth client redirect URIs confirmed`);
      } else {
        warnings.push('OAuth client redirect URIs not confirmed');
      }
    } else {
      console.log(`      ${chalk.dim('→')} ${chalk.cyan(gcpCredentialsUrl)}`);
      console.log(`      ${chalk.dim('→')} (rerun in an interactive terminal to confirm)`);
      needsInteractive = 'confirm the OAuth client origins + redirect URIs (the run opens the console for you)';
      warnings.push('OAuth client redirect URIs not confirmed');
    }
  } else if (googleClientId) {
    console.log(`      ${chalk.green('✓')} OAuth client redirect URIs configured`);
  }

  // === Authorized domains ===
  const authorizedDomains = config.authorizedDomains || [];
  const domainsToAdd = [
    domain,
    `${projectId}.firebaseapp.com`,
    `${projectId}.web.app`,
    'localhost',
  ].filter((d) => !authorizedDomains.includes(d));

  await patchConfig(`Authorized domains${domainsToAdd.length > 0 ? ` (${domainsToAdd.join(', ')})` : ''}`, domainsToAdd.length > 0, {
    authorizedDomains: [...authorizedDomains, ...domainsToAdd],
  });

  return {
    ...(warnings.length > 0 ? { status: 'warned', reason: warnings.join('; ') } : {}),
    output: {
      authentication: {
        enabled,
        oauthRedirectsConfigured,
        ...(needsInteractive ? { needsInteractive } : {}),
      },
    },
  };
};
