/**
 * Ensure Cloudflare Email Routing is enabled and forwarding rules are synced, in an
 * active zone. The service runs it only when the mailbox provider's registry entry
 * says `routing` (cloudflare); rules come from domain.email.forwarding
 * [{ from: 'support' | '*', to: 'inbox@…' }], the zone's whole list: every
 * other rule is removed and a catch-all config does not ask for is turned
 * off. `false` is none; an empty list is asked for, and removes nothing.
 *
 * A rule to an inbox that has not confirmed waits for it: the inbox is sent an
 * email, and a run in a terminal writes the rule again until it has confirmed.
 */
const chalk = require('chalk').default;
const { pollWithSpinner } = require('@omega.js/devkit/flows');
const { pressEnterToOpen } = require('@omega.js/devkit/prompt');
const { change } = require('../../../lib/change.js');
const { canWait, finishWith } = require('../../../lib/run-gates.js');
const { writeWhenReady, DNS_LIMIT_MS } = require('../../../lib/write-when-ready.js');
const { resolveConfigValue } = require('../../../lib/config-flow.js');
const { printRemoved } = require('../../../lib/removed.js');
const { isNotFound, listAll } = require('../../edge/lib/cloudflare-api.js');
const { cacheRead } = require('../../edge/lib/read-cache.js');
const { accountId: resolveAccountId } = require('../../edge/lib/account-id.js');
const { otherMailServers } = require('../../edge/lib/dns-records-helpers.js');
const { hasZone, refuseTwice } = require('../../edge/lib/ruleset-helper.js');
const { runZone, isActive } = require('../../edge/lib/run-zone.js');

// Cloudflare's own link to the page that lists the inboxes, which finds the account itself
const INBOXES_URL = 'https://dash.cloudflare.com/?to=/:account/email-service/routing';
const VERIFY_HELP = `Verify at: ${chalk.cyan(INBOXES_URL)}, then ${finishWith('domain')}`;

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

// What a rule waits for while its inbox has not confirmed, nothing for any other refusal
const awaits = (inbox) => (error) => (isUnverifiedError(error) ? `${inbox} has not confirmed yet that it takes forwarded email` : undefined);

/** Ask an inbox to confirm, answering null when Cloudflare refused to send it the email. */
async function askInbox(context, inbox) {
  const { cloudflareApi: api, domain } = context;
  const accountId = await resolveAccountId(context, (await runZone(context, domain)).id);

  return change(context, {
    what: `ask ${inbox} to confirm that it takes forwarded email`,
    write: () => api.makeRequest(`/accounts/${accountId}/email/routing/addresses`, {
      method: 'POST',
      body: JSON.stringify({ email: inbox }),
    }),
    known: (error) => error.message.includes('already exists'),
  });
}

/**
 * Write a rule that forwards to `inbox`. Cloudflare refuses one until its inbox has
 * confirmed, so its first refusal asks the inbox to, and a run in a terminal opens the
 * dashboard and writes the rule again until Cloudflare takes it.
 *
 * @param {Object} context - Handler context
 * @param {string} inbox - The address the rule forwards to
 * @param {Function} call - The write of the rule
 * @returns {Promise<*>} What `call` gave
 * @throws {Error} Cloudflare's last refusal of the rule
 */
function writeConfirmed(context, inbox, call) {
  const { options = {} } = context;
  let asked;

  const write = async () => {
    try {
      return await call();
    } catch (error) {
      if (isUnverifiedError(error) && asked === undefined) asked = await askInbox(context, inbox);
      throw error;
    }
  };

  return writeWhenReady(write, {
    options,
    // An inbox that was never asked cannot confirm, so nobody waits for it
    waits: (error) => isUnverifiedError(error) && asked !== null,
    message: 'Checking verification',
    beforeWait: async () => {
      console.log(`      ${chalk.yellow('⚠')} ${chalk.cyan(inbox)} has to confirm: open the email Cloudflare sent it`);
      await pressEnterToOpen(INBOXES_URL, 'the Email Routing page', { env: options.env });
    },
  });
}

// Print a warning, and answer the return that makes the step one
function warn(reason) {
  console.log(`      ${chalk.yellow('⚠')} ${reason}`);
  return { status: 'warned', reason };
}

// The zone's Email Routing settings, or null for a zone Cloudflare holds none for
async function readRouting(api, zoneId) {
  try {
    return (await api.makeRequest(`/zones/${zoneId}/email/routing`)).result;
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return null;
  }
}

/**
 * The zone's Email Routing settings after it was turned on, once Cloudflare has finished:
 * it can need the zone's DNS records first.
 *
 * @param {Object} context - Handler context
 * @param {string} zoneId - The zone
 * @returns {Promise<Object|null>} The settings, not enabled when the wait was skipped or ran out
 */
async function readTurnedOn({ cloudflareApi: api, options }, zoneId) {
  const routing = await readRouting(api, zoneId);
  if (routing?.enabled || !canWait(options)) return routing;

  const { result = routing } = await pollWithSpinner({
    check: async () => {
      // A look that failed says nothing of the routing: ask again
      const fresh = await readRouting(api, zoneId).catch(() => null);
      return fresh?.enabled ? { done: true, result: fresh } : { done: false };
    },
    intervalMs: 5000,
    limitMs: DNS_LIMIT_MS,
    message: 'Waiting for Cloudflare to finish turning on email routing',
    indent: '      ',
    env: options?.env,
  });

  return result;
}

/**
 * Ask for the first forwarding rule when the list is empty. Disable lands
 * `false` at `domain.email.forwarding`, which every reader takes as no rules.
 */
async function askEmailForwarding(context) {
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

  const zone = await runZone(context, domain);
  if (!hasZone({ zoneId: zone?.id, zoneDomain: domain })) return;

  const zoneId = zone.id;
  const { email: emailConfig } = brandConfig.domain;

  // A list naming one address twice is a config error, refused before any write
  refuseTwice((emailConfig.forwarding || []).map((rule) => rule.from), 'forwarding rule', 'address');

  // === READ: routing status ===
  let routing = await readRouting(api, zoneId);

  if (!routing?.enabled) {
    // The `nameservers` step has done the waiting for the zone. A dry run plans what follows it
    if (!isActive(zone) && !options.dryRun) {
      return warn(`Email routing waits until Cloudflare calls the zone active; ${finishWith('domain')}`);
    }

    // Beside another mail server Cloudflare refuses to turn routing on (its error 2008)
    const mailRecords = await listAll(api, `/zones/${zoneId}/dns_records?type=MX&per_page=5000`);
    const others = otherMailServers(mailRecords, { brandConfig, domain, dryRun: options.dryRun });
    if (others.length > 0) {
      return warn(`Email routing stays off: Cloudflare refuses it beside another mail server, here ${others.map(({ content }) => content).join(', ')}. To keep that server, set domain.email.providers to false; else delete it, in the zone and in dns.records`);
    }

    const enabled = await change(context, {
      what: 'enable email routing',
      write: () => api.makeRequest(`/zones/${zoneId}/email/routing/enable`, { method: 'POST' }),
    });
    if (!enabled && !options.dryRun) return;
    if (enabled) routing = await readTurnedOn(context, zoneId);
  }

  let stillOff;
  if (routing?.enabled) {
    console.log(`      ${chalk.green('✓')} Email routing enabled`);
  } else if (!options.dryRun) {
    stillOff = warn(`Email routing is still off after it was turned on: Cloudflare may need its DNS records first; ${finishWith('domain')}`);
  }

  // `false` is none, so every rule goes; an empty list is a question not yet
  // answered, so a run that could not ask removes nothing
  const forwarding = emailConfig.forwarding;
  if (forwarding !== false && !forwarding?.length) {
    console.log(`      ${chalk.dim('→')} No forwarding rules configured`);
    return stillOff;
  }
  const desiredRules = forwarding || [];

  // Split catch-all from regular rules: Cloudflare uses a separate endpoint for catch-all
  const desiredCatchAll = desiredRules.find((r) => r.from === '*');
  const desiredRegular = desiredRules.filter((r) => r.from !== '*');

  const existingRules = await listAll(api, `/zones/${zoneId}/email/routing/rules`);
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

  // The addresses, `*` for the catch-all, whose new rule was refused or waits for its inbox
  const unmade = new Set();

  // --- Catch-all rule (separate API endpoint) ---
  if (desiredCatchAll) {
    const inbox = desiredCatchAll.to;
    const currentAction = currentCatchAll?.actions?.[0];
    const alreadyCorrect = currentCatchAll?.enabled
      && currentAction?.type === 'forward'
      && currentAction?.value?.[0] === inbox;

    if (alreadyCorrect) {
      console.log(`      ${chalk.green('✓')} ${chalk.cyan('*')} → ${chalk.dim(inbox)}`);
    } else {
      const made = await change(context, {
        what: `forward every other address to ${inbox}`,
        write: () => writeConfirmed(context, inbox, () => api.makeRequest(`/zones/${zoneId}/email/routing/rules/catch_all`, {
          method: 'PUT',
          body: JSON.stringify({
            matchers: [{ type: 'all' }],
            actions: [{ type: 'forward', value: [inbox] }],
            enabled: true,
            name: CATCH_ALL_NAME,
          }),
        })),
        known: awaits(inbox),
        help: VERIFY_HELP,
      });
      if (!made && !options.dryRun) unmade.add('*');
    }
  }

  // --- Regular rules ---
  for (const desired of desiredRegular) {
    const { to: inbox } = desired;
    const address = `${desired.from}@${domain}`;

    if (keptRules.some((rule) => forwardsConfigured(rule, desired, domain))) {
      console.log(`      ${chalk.green('✓')} ${chalk.cyan(address)} → ${chalk.dim(inbox)}`);
      continue;
    }

    const made = await change(context, {
      what: `forward ${address} to ${inbox}`,
      write: () => writeConfirmed(context, inbox, () => api.makeRequest(`/zones/${zoneId}/email/routing/rules`, {
        method: 'POST',
        body: JSON.stringify({
          matchers: [{ type: 'literal', field: 'to', value: address }],
          actions: [{ type: 'forward', value: [inbox] }],
          enabled: true,
          name: forwardName(address),
        }),
      })),
      known: awaits(inbox),
      help: VERIFY_HELP,
    });
    if (!made && !options.dryRun) unmade.add(address);
  }

  // Every regular rule config does not keep goes, but for one whose replacement was not made:
  // the new rule of its address, or the catch-all for an address config names no more
  const listed = new Set(desiredRegular.map((d) => `${d.from}@${domain}`));
  for (const rule of rulesToDelete) {
    const address = rule.matchers?.[0]?.value;
    if (unmade.has(listed.has(address) ? address : '*')) {
      console.log(`      ${chalk.dim(`⊘ ${ruleLabel(rule)} stays until its new rule is made`)}`);
      continue;
    }
    await change(context, {
      what: `remove the forwarding rule ${ruleLabel(rule)}`,
      write: () => api.makeRequest(`/zones/${zoneId}/email/routing/rules/${rule.tag}`, { method: 'DELETE' }),
    });
  }

  // A catch-all config does not ask for takes the mail of each address whose rule is not made yet
  if (disableCatchAll && unmade.size > 0) {
    console.log(`      ${chalk.dim(`⊘ The catch-all stays on until the rule of ${[...unmade].join(', ')} is made`)}`);
  } else if (disableCatchAll) {
    await change(context, {
      what: 'turn off the catch-all',
      write: () => api.makeRequest(`/zones/${zoneId}/email/routing/rules/catch_all`, {
        method: 'PUT',
        body: JSON.stringify({
          matchers: [{ type: 'all' }],
          actions: [{ type: 'drop' }],
          enabled: false,
        }),
      }),
    });
  }

  return stillOff;
};
