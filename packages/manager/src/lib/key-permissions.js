/**
 * What omega's keys and sign-ins may do, for the services that need it to know: the look a
 * `permissions` step takes before anything needs the permission, and the text of a call as the
 * list finds a permission by it. The list itself is the env schema's rows (@omega.js/config).
 *
 * Only a service that lists what its key holds has such a step, and the step costs one read. A
 * permission no step looks for is named by the call that is refused.
 */
const chalk = require('chalk').default;
const { accessTitle, envSchemaEntry, noteMissing, permissionIds } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');

/**
 * A request as the permission list reads it.
 *
 * @param {string} address - The endpoint, or the whole url
 * @param {{ method?: string, body?: * }} [options] - The request's own, as fetch takes them
 * @returns {string} `<METHOD> <address> <body>`, with no body when it is no text
 */
function callText(address, { method = 'GET', body } = {}) {
  return [method, address, ...(typeof body === 'string' ? [body] : [])].join(' ');
}

/**
 * Print the lines of a check and answer its step.
 *
 * @param {string} title - What the lines call the key or the sign-in
 * @param {string[]} lines - One per missing permission
 * @returns {{ status: 'warned', reason: string }} The other steps still run
 */
function warnPermissions(title, lines) {
  for (const line of lines) {
    console.log(`      ${chalk.yellow('⚠')} ${line}`);
  }

  return { status: 'warned', reason: `${title} is missing ${lines.length} permission(s)` };
}

/**
 * Judge what a key or a sign-in holds against the list, the answer of a `permissions` step.
 *
 * @param {object} context - Handler context: `brandConfig`, and `options` with the run's `env`
 * @param {string} key - The env schema row
 * @param {string[]|null} held - The service's own words for what it holds, null when the service lists none
 * @returns {object|undefined} A warned return when one is missing
 */
function checkPermissions(context, key, held) {
  const { brandConfig, options: { env = process.env } = {} } = context;
  const { service, permissions } = envSchemaEntry(key);
  const title = accessTitle(key, env);

  if (held === null) {
    console.log(`      ${chalk.dim(`⊘ ${service} lists no permissions for this token: a refused call names what is missing`)}`);
    return undefined;
  }

  const marketing = SERVICE_SWITCHES.campaigns(brandConfig);
  const missing = permissions
    .filter((permission) => !permission.unchecked && (marketing || !permission.marketing))
    .filter((permission) => !permissionIds(permission).every((id) => held.includes(id)));

  if (missing.length === 0) {
    console.log(`      ${chalk.green('✓')} ${title} holds every permission omega needs`);
    return undefined;
  }

  return warnPermissions(title, missing.map((permission) => noteMissing(key, permission, { env })));
}

module.exports = { callText, checkPermissions, warnPermissions };
