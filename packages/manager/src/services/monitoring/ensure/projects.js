/**
 * Ensure the org, the brand's team, and one Sentry project per target. The org is
 * monitoring.providers.sentry.org, else the token's single org, written back there, and a
 * token seeing SEVERAL orgs is asked which one.
 *
 * Both are found by their SLUG, which never changes, since a project's address hangs on it:
 * the team's is the brand id, a project's is `{brand.id}-{target}`. Their names are the
 * titles Google Analytics carries too (lib/target-titles.js), corrected on every run.
 */
const chalk = require('chalk').default;
const { targetEntries } = require('@omega.js/config');
const { SERVICE_SWITCHES } = require('@omega.js/config/env-when');
const { change } = require('../../../lib/change.js');
const { writeBrandConfig } = require('../../../lib/config-write.js');
const { resolveConfigValue } = require('../../../lib/config-flow.js');
const { brandTitle, targetTitle } = require('../../../lib/target-titles.js');

// Sentry platform slugs per target TYPE, which Sentry validates: Electron's is
// the top-level 'electron', NOT the UI alias 'javascript-electron' (400 Invalid
// platform).
const TARGET_PLATFORMS = {
  web: 'javascript',
  backend: 'node',
  desktop: 'electron',
  extension: 'javascript',
};

// Any other type's: omega does not know what a custom target runs
const OTHER_PLATFORM = 'other';

// The longest name Sentry takes for a new project and for a team
const PROJECT_NAME_LIMIT = 50;
const TEAM_NAME_LIMIT = 64;

module.exports = async function ensureProjects(context) {
  const { sentryApi: api, brandConfig, options = {} } = context;
  const brandId = brandConfig.brand.id;

  // === Resolve the org (config wins; a lone token org self-heals into config) ===
  const orgs = await api.getOrganizations();
  const configured = brandConfig.monitoring.providers.sentry.org;
  let org = configured
    ? orgs.find((candidate) => candidate.slug === configured)
    : (orgs.length === 1 ? orgs[0] : null);

  // Several orgs and none in config is a question, so ASK it. Zero orgs offers no
  // choice, and a configured but invisible org is a different problem: both keep
  // their warn below. `gate: false`, since the service already gated on its token.
  if (!org && !configured && orgs.length > 0) {
    const picked = await resolveConfigValue(context, {
      path: 'monitoring.providers.sentry.org',
      label: 'Sentry organization',
      choices: async () => orgs,
      getName: (candidate) => candidate.slug,
      getValue: (candidate) => candidate.slug,
      disablePath: SERVICE_SWITCHES.monitoring.path,
      gate: false,
    });
    org = picked ? orgs.find((candidate) => candidate.slug === picked) : null;
  }

  if (!org) {
    if (configured) {
      console.log(`      ${chalk.yellow('⚠')} monitoring.providers.sentry.org '${configured}' is not visible to this token ${chalk.dim(`(it sees: ${orgs.map((candidate) => candidate.slug).join(', ') || 'none'})`)}`);
    } else {
      console.log(`      ${chalk.yellow('⚠')} The token sees ${orgs.length} orgs: set monitoring.providers.sentry.org in omega.json5 to pick one`);
    }
    return { status: 'warned', reason: 'no Sentry org resolved: set monitoring.providers.sentry.org', output: { projects: { orgUnresolved: true } } };
  }

  // Multi-region SaaS: all org-scoped calls go to the org's home region
  api.setRegionUrl(org.links?.regionUrl);

  // Self-heal — skipped when the ask above already landed the pick (it patches
  // the in-memory config too, so this reads the CURRENT state, not `configured`)
  if (!brandConfig.monitoring.providers.sentry.org) {
    writeBrandConfig(context, { 'monitoring.providers.sentry.org': org.slug });
  }

  // A project's slug carries the NAME the brand gave its target: a web target
  // called `site` is `<id>-site`
  const targets = targetEntries(brandConfig).map((entry) => ({ ...entry, slug: `${brandId}-${entry.name}` }));
  if (targets.length === 0) {
    console.log(`      ${chalk.dim('⊘ No targets enabled')}`);
    return { state: { org: org.slug, projectMap: {} } };
  }

  const existing = await api.getProjects(org.slug, targets.map(({ slug }) => slug));
  // The brand's team carries its projects, so none is made without it
  const teamReady = await ensureTeam(context, org.slug) || options.dryRun;

  const projectMap = {};

  for (const target of targets) {
    const { slug } = target;
    const name = fitName(brandConfig.brand, targetTitle(brandConfig.brand, target), PROJECT_NAME_LIMIT);
    const match = existing.find((project) => project.slug === slug);

    if (match) {
      console.log(`      ${chalk.green('✓')} ${chalk.cyan(slug)} exists`);
      projectMap[target.name] = { id: match.id, slug };
      await ensureName(context, `project ${slug}`, match, name, () => api.updateProject(org.slug, slug, { name }));
    } else if (teamReady) {
      const platform = TARGET_PLATFORMS[target.type] || OTHER_PLATFORM;
      const made = await change(context, {
        what: `create the Sentry project ${slug} (${platform})`,
        write: () => api.createProject(org.slug, brandId, { name, slug, platform }),
      });
      if (made) projectMap[target.name] = { id: made.answer.id, slug: made.answer.slug };
    }
  }

  return { state: { org: org.slug, projectMap } };
};

/** Whether the brand's team is in the organization, made when it is not. */
async function ensureTeam(context, orgSlug) {
  const { sentryApi: api, brandConfig: { brand } } = context;
  const slug = brand.id;
  const name = fitName(brand, brandTitle(brand), TEAM_NAME_LIMIT);

  const team = (await api.getTeams(orgSlug, [slug])).find((candidate) => candidate.slug === slug);
  if (team) {
    await ensureName(context, `team ${slug}`, team, name, () => api.updateTeam(orgSlug, slug, { name }));
    return true;
  }

  const made = await change(context, {
    what: `create the Sentry team ${slug}`,
    write: () => api.createTeam(orgSlug, { slug, name }),
  });
  return Boolean(made);
}

/**
 * A title as Sentry takes it: one that is too long loses the end of the brand's name, and
 * keeps what tells it from its siblings, the target's words or the address in brackets.
 *
 * @param {{ name: string }} brand - The config's `brand` section
 * @param {string} title - One that opens with the brand's name (lib/target-titles.js)
 * @param {number} limit
 * @returns {string}
 */
function fitName(brand, title, limit) {
  // Counted in whole signs, as Sentry does, so no emoji is cut in two
  if ([...title].length <= limit) return title;

  const end = title.slice(brand.name.length);
  const room = Math.max(0, limit - [...end].length);
  const start = [...brand.name].slice(0, room).join('').trimEnd();

  // An address longer than the limit is cut too, since nothing else is left to
  return [...`${start}${end}`.trimStart()].slice(0, limit).join('');
}

/** Rename a team or a project whose name is not the one its brand gives it. */
async function ensureName(context, what, { name: current }, name, write) {
  if (current !== name) {
    await change(context, { what: `rename the Sentry ${what} to "${name}"`, write });
  }
}
