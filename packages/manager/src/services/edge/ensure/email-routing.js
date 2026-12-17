/**
 * Ensure Cloudflare Email Routing is enabled and forwarding rules are synced.
 * Only runs when the mailbox provider's registry entry says `routing`
 * (cloudflare); rules come from domain.email.forwarding
 * [{ from: 'support' | '*', to: 'inbox@…' }], the zone's whole list: every
 * other rule is removed and a catch-all config does not ask for is turned
 * off. `false` is none; an empty list is asked for, and removes nothing.
 *
 * Unverified destination addresses: a verification email is sent; interactive
 * runs open the dashboard and retry the rule write until the address verifies;
 * non-interactive/dry runs return warned with the dashboard URL, rerun after.
 */
const chalk = require('chalk').default;
const { openBrowserAndPoll } = require('@omega.js/devkit/flows');
const { resolveConfigValue } = require('../../../lib/config-flow.js');
const { cacheRead } = require('../lib/read-cache.js');
const { accountId: resolveAccountId } = require('../lib/account-id.js');
const { getZoneId, zoneGate, refuseTwice } = require('../lib/ruleset-helper.js');
const { printRemoved } = require('../../../lib/removed.js');
const { DOMAIN_PROVIDERS, resolveEmailProvider } = require('../../domain/lib/providers.js');
const { canPrompt, dryRunPlan } = require('../../../lib/run-gates.js');

// The names omega gives the rules it writes; they decide nothing about what goes
const CATCH_ALL_NAME = 'Catch-all';
const forwardName = (address) => `Forward ${address}`;

// Whether a rule forwards `address` to `inbox` alone
function forwardsTo(rule, address, inbox) {
  const matcher = rule.matchers?.[0];
  const action = rule.actions?.[0];
  return matcher?.type === 'literal' && matcher.value === address
    && action?.type === 'forward' && action.value?.length === 1 && action.value[0] === inbox;
}

// Whether a rule is on and forwards the configured `desired` address to its inbox alone
function forwardsConfigured(rule, desired, domain) {
  return rule.enabled === true && forwardsTo(rule, `${desired.from}@${domain}`, desired.to);
}

// A removed rule on the printed line: `<address> → <inbox>`, or its action when it forwards nowhere
function ruleLabel(rule) {
  const action = rule.actions?.[0];
  const target = action?.type === 'forward' ? action.value?.join(', ') : action?.type;
  return `${rule.matchers?.[0]?.value ?? rule.name} → ${target}`;
}

function isUnverifiedError(error) {
  return error.message.includes('2054') || error.message.toLowerCase().includes('not verified');
}

/**
 * Send a verification email for the destination; interactive runs then open
 * the dashboard and retry the rule write until the address verifies.
 *
 * @returns {boolean} - true when the rule landed after verification
 */
async function handleUnverified(context, destination, retryWrite) {
  const { cloudflareApi: api, options = {} } = context;
  console.log(`      ${chalk.yellow('⚠')} Destination ${chalk.cyan(destination)} is not verified in Cloudflare`);

  const accountId = await resolveAccountId(context);
  try {
    await api.makeRequest(`/accounts/${accountId}/email/routing/addresses`, {
      method: 'POST',
      body: JSON.stringify({ email: destination }),
    });
    console.log(`      ${chalk.dim('→')} Verification email sent to ${chalk.cyan(destination)}`);
  } catch (verifyError) {
    if (verifyError.message.includes('already exists')) {
      console.log(`      ${chalk.dim('→')} Verification already pending for ${chalk.cyan(destination)}`);
    } else {
      console.log(`      ${chalk.yellow('⚠')} Could not send verification email${chalk.dim(`: ${verifyError.message}`)}`);
    }
  }

  const dashboardUrl = `https://dash.cloudflare.com/${accountId}/email-routing/destination-addresses`;

  if (canPrompt(options)) {
    const result = await openBrowserAndPoll({
      url: dashboardUrl,
      label: 'the Cloudflare destination-addresses page',
      promptMessage: `Verify ${chalk.cyan(destination)} in Cloudflare Email Routing (check the inbox).`,
      waitMessage: 'Checking verification',
      indent: '      ',
      env: options.env,
      check: async () => {
        try {
          await retryWrite();
          return { done: true };
        } catch (error) {
          if (isUnverifiedError(error)) {
            return { done: false };
          }
          return { done: true, error: error.message };
        }
      },
    });

    if (result.success) {
      console.log(`      ${chalk.green('✓')} Verified: rule created`);
      return true;
    }
    if (result.error) {
      console.log(`      ${chalk.yellow('⚠')} Rule write failed${chalk.dim(`: ${result.error}`)}`);
    }
  }

  console.log(`      ${chalk.dim(`Verify at: ${dashboardUrl}, then rerun`)}`);
  return false;
}

/**
 * For a provider that routes mail, ask for the first forwarding rule when the
 * list is empty. Disable lands `false` at `domain.email.forwarding`, which
 * every reader takes as no rules.
 */
async function askEmailForwarding(context) {
  if (!DOMAIN_PROVIDERS.mailbox[resolveEmailProvider(context.brandConfig)]?.routing) {
    return;
  }

  await resolveConfigValue(context, {
    path: 'domain.email.forwarding',
    label: 'Email forwarding',
    instructions: ['One address on the domain (or * for all of them) and the inbox it forwards to.'],
    present: (rules) => rules === false || rules.length > 0,
    entry: [
      { message: 'Address to forward (support, or * for all):', validate: (val) => (/^(\*|[^@\s]+)$/.test(val.trim()) ? true : 'A name before the @, or *') },
      { message: 'Inbox it forwards to:', validate: (val) => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val.trim()) ? true : 'An email address') },
    ],
    getValue: ([from, to]) => [{ from, to }],
  });
}

module.exports = async function ensureEmailRouting(context) {
  const { cloudflareApi: api, brandRoot, domain, brandConfig, options = {} } = context;
  await askEmailForwarding(context);
  const zoneId = getZoneId(context);
  const gated = zoneGate(context, 'emailRouting');
  if (gated) return gated;
  const emailConfig = brandConfig.domain?.email;

  if (!DOMAIN_PROVIDERS.mailbox[resolveEmailProvider(brandConfig)]?.routing) {
    console.log(`      ${chalk.dim('⊘ Email provider is not cloudflare: nothing to route')}`);
    return;
  }

  // A list naming one address twice is a config error, refused before any write
  refuseTwice((emailConfig.forwarding || []).map((rule) => rule.from), 'forwarding rule', 'address');

  // === READ: routing status ===
  let routing = null;
  try {
    const resp = await api.makeRequest(`/zones/${zoneId}/email/routing`);
    routing = resp.result;
  } catch {
    if (options.dryRun) {
      return dryRunPlan('enable email routing', { status: 'success', output: { emailRouting: { planned: 'enable' } } });
    }
    console.log(`      ${chalk.dim('→')} Enabling email routing...`);
    await api.makeRequest(`/zones/${zoneId}/email/routing/enable`, { method: 'POST' });
    const resp = await api.makeRequest(`/zones/${zoneId}/email/routing`);
    routing = resp.result;
  }

  if (routing?.enabled) {
    console.log(`      ${chalk.green('✓')} Email routing enabled`);
  } else {
    console.log(`      ${chalk.yellow('⚠')} Email routing not yet active (may need DNS propagation)`);
  }

  // `false` is none, so every rule goes; an empty list is a question not yet
  // answered, so a run that could not ask removes nothing
  const forwarding = emailConfig.forwarding;
  if (forwarding !== false && !forwarding?.length) {
    console.log(`      ${chalk.dim('→')} No forwarding rules configured`);
    return { output: { emailRouting: { enabled: true, rules: 0 } } };
  }
  const desiredRules = forwarding || [];

  // Split catch-all from regular rules — Cloudflare uses a separate endpoint for catch-all
  const desiredCatchAll = desiredRules.find((r) => r.from === '*');
  const desiredRegular = desiredRules.filter((r) => r.from !== '*');

  const existingResp = await api.makeRequest(`/zones/${zoneId}/email/routing/rules`);
  const existingRules = existingResp.result || [];
  const catchAllResp = await api.makeRequest(`/zones/${zoneId}/email/routing/rules/catch_all`);
  const currentCatchAll = catchAllResp.result;
  cacheRead(brandRoot, 'email-routing', { routing, rules: existingRules });

  // Config is the zone's whole list: per configured address, the first rule
  // that is on and forwards it to config's inbox alone stays; a later one is a twin
  const regularRules = existingRules.filter((rule) => rule.matchers?.[0]?.type !== 'all');
  const keptRules = desiredRegular
    .map((d) => regularRules.find((rule) => forwardsConfigured(rule, d, domain)))
    .filter(Boolean);
  const isTwin = (rule) => desiredRegular.some((d) => forwardsConfigured(rule, d, domain));
  const rulesToDelete = regularRules.filter((rule) => !keptRules.includes(rule));
  const disableCatchAll = !desiredCatchAll && currentCatchAll?.enabled === true;
  printRemoved([
    ...rulesToDelete.map((rule) => (isTwin(rule) ? `${ruleLabel(rule)} (${rule.tag})` : ruleLabel(rule))),
    ...(disableCatchAll ? ['catch-all'] : []),
  ]);

  let created = 0;
  let updated = 0;
  let skipped = 0;
  let deleted = 0;
  let unverified = 0;
  let planned = 0;

  // --- Catch-all rule (separate API endpoint) ---
  if (desiredCatchAll) {
    const currentAction = currentCatchAll?.actions?.[0];
    const alreadyCorrect = currentCatchAll?.enabled
      && currentAction?.type === 'forward'
      && currentAction?.value?.[0] === desiredCatchAll.to;

    if (alreadyCorrect) {
      console.log(`      ${chalk.green('✓')} ${chalk.cyan('*')} → ${chalk.dim(desiredCatchAll.to)}`);
      skipped++;
    } else if (options.dryRun) {
      dryRunPlan(`set catch-all → ${desiredCatchAll.to}`);
      planned++;
    } else {
      console.log(`      ${chalk.dim('→')} Updating catch-all: ${chalk.cyan('*')} → ${chalk.dim(desiredCatchAll.to)}`);
      const putCatchAll = () => api.makeRequest(`/zones/${zoneId}/email/routing/rules/catch_all`, {
        method: 'PUT',
        body: JSON.stringify({
          matchers: [{ type: 'all' }],
          actions: [{ type: 'forward', value: [desiredCatchAll.to] }],
          enabled: true,
          name: CATCH_ALL_NAME,
        }),
      });
      try {
        await putCatchAll();
        console.log(`      ${chalk.green('✓')} Updated`);
        updated++;
      } catch (error) {
        if (!isUnverifiedError(error)) throw error;
        const resolved = await handleUnverified(context, desiredCatchAll.to, putCatchAll);
        if (resolved) {
          updated++;
        } else {
          unverified++;
        }
      }
    }
  }

  // --- Regular rules ---
  for (const desired of desiredRegular) {
    const matcherValue = `${desired.from}@${domain}`;

    if (keptRules.some((rule) => forwardsConfigured(rule, desired, domain))) {
      console.log(`      ${chalk.green('✓')} ${chalk.cyan(matcherValue)} → ${chalk.dim(desired.to)}`);
      skipped++;
      continue;
    }

    if (options.dryRun) {
      dryRunPlan(`create ${matcherValue} → ${desired.to}`);
      planned++;
      continue;
    }

    console.log(`      ${chalk.dim('→')} Creating rule: ${chalk.cyan(matcherValue)} → ${chalk.dim(desired.to)}`);

    const postRule = () => api.makeRequest(`/zones/${zoneId}/email/routing/rules`, {
      method: 'POST',
      body: JSON.stringify({
        matchers: [{ type: 'literal', field: 'to', value: matcherValue }],
        actions: [{ type: 'forward', value: [desired.to] }],
        enabled: true,
        name: forwardName(matcherValue),
      }),
    });

    try {
      await postRule();
      console.log(`      ${chalk.green('✓')} Created`);
      created++;
    } catch (error) {
      if (!isUnverifiedError(error)) throw error;
      const resolved = await handleUnverified(context, desired.to, postRule);
      if (resolved) {
        created++;
      } else {
        unverified++;
      }
    }
  }

  // Every regular rule config does not keep goes, then a catch-all config does not ask for is turned off
  for (const rule of rulesToDelete) {
    if (options.dryRun) {
      planned++;
      continue;
    }
    await api.makeRequest(`/zones/${zoneId}/email/routing/rules/${rule.tag}`, { method: 'DELETE' });
    deleted++;
  }

  if (disableCatchAll) {
    if (options.dryRun) {
      planned++;
    } else {
      await api.makeRequest(`/zones/${zoneId}/email/routing/rules/catch_all`, {
        method: 'PUT',
        body: JSON.stringify({
          matchers: [{ type: 'all' }],
          actions: [{ type: 'drop' }],
          enabled: false,
        }),
      });
      deleted++;
    }
  }

  return {
    status: unverified > 0 ? 'warned' : 'success',
    ...(unverified > 0 ? { reason: `${unverified} destination address(es) unverified` } : {}),
    output: { emailRouting: { enabled: true, created, updated, skipped, deleted, unverified, ...(planned > 0 && { planned }) } },
  };
};
