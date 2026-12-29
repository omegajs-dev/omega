/**
 * DNS records helpers: pure logic for building the desired record set, diffing it
 * against the existing records, normalizing TXT content (SPF/DMARC), and
 * inferring canonical comments.
 *
 * One block in the dns object is NOT config: `sendgrid` ({ id, whitelabel,
 * linkBrandingValid }) is what the ensure handler read live off SendGrid and
 * folded in, so the builder stays pure. The config keys: docs/manager/edge.md.
 */
const { isIPv6 } = require('node:net');
const chalk = require('chalk').default;
const { shortIPv6 } = require('@omega.js/config/ipv6');
const { DOMAIN_PROVIDERS, resolveEmailProvider } = require('../../domain/lib/providers.js');

// =============================================================================
// RECORD IDENTITY
// =============================================================================

// Cloudflare keeps a name without its last dot, and an IPv6 address in its short form
const bare = (text = '') => text.toLowerCase().replace(/\.$/, '');
const shortForm = (content) => (isIPv6(content || '') ? shortIPv6(content) : bare(content));

// The place a record stands at: a name can hold several A, AAAA or MX, each with its own value
const placeOf = ({ type, name }) => `${type}:${bare(name)}`;

const sameRecord = (a, b) => placeOf(a) === placeOf(b) && shortForm(a.content) === shortForm(b.content);

const isAmong = (records, record) => records.some((r) => sameRecord(r, record));
const isPlaced = (records, record) => records.some((r) => placeOf(r) === placeOf(record));

// =============================================================================
// BUILD REQUIRED STATIC RECORDS
// =============================================================================

// The types Cloudflare can put its proxy in front of. A name holds an alias or addresses,
// never both, so one the brand writes there stands against omega's of the other kind
const PROXIABLE_TYPES = ['A', 'AAAA', 'CNAME'];
const excludes = (type, other) => type === other
  || (type === 'CNAME' ? PROXIABLE_TYPES.includes(other) : other === 'CNAME' && PROXIABLE_TYPES.includes(type));

/** The records the brand writes itself, in dns.records. */
function buildCustomRecords(domain, dnsConfig) {
  if (!Array.isArray(dnsConfig?.records)) return [];

  return dnsConfig.records.map((record) => ({
    type: record.type,
    name: record.name === '@' ? domain : (record.name.includes('.') ? record.name : `${record.name}.${domain}`),
    content: record.content,
    proxied: record.proxied !== undefined ? record.proxied : PROXIABLE_TYPES.includes(record.type),
    comment: record.comment || '',
    ...(record.priority !== undefined && { priority: record.priority }),
  }));
}

function buildRequiredRecords(domain, dnsConfig, isSubdomainProject = false, emailProvider = null) {
  const customRecords = buildCustomRecords(domain, dnsConfig);
  const defaultRecords = [];

  const hasCustomOverride = (type, name) =>
    customRecords.some((r) => excludes(r.type, type) && bare(r.name) === bare(name));

  // TXT records coexist at one name (SPF + a verification token at the apex is
  // the normal case) — custom TXT records are ADDITIVE, never suppressing a
  // default. Override suppression applies to the unique-ish types only.
  const addDefault = (record) => {
    if (record.type === 'TXT' || !hasCustomOverride(record.type, record.name)) {
      defaultRecords.push(record);
    }
  };

  // GitHub Pages A + AAAA for apex/subdomain
  addDefault({ type: 'A', name: domain, content: '185.199.108.153', proxied: true, comment: 'GitHub Pages IP' });
  addDefault({ type: 'AAAA', name: domain, content: '2606:50c0:8000::153', proxied: true, comment: 'GitHub Pages IP' });

  // Subdomain projects: no email/verification records — return early
  if (isSubdomainProject) {
    return [...customRecords, ...defaultRecords];
  }

  // www CNAME -> root
  addDefault({ type: 'CNAME', name: `www.${domain}`, content: domain, proxied: true, comment: 'Redirect www to root domain' });

  // MX (email provider)
  const mailbox = DOMAIN_PROVIDERS.mailbox[emailProvider];
  for (const { host, priority } of mailbox?.mx || []) {
    addDefault({ type: 'MX', name: domain, content: host, priority, comment: mailbox.label });
  }

  // SPF
  const spfIncludes = [...(dnsConfig?.spfIncludes || [])];
  if (mailbox) spfIncludes.push(mailbox.spf);

  if (spfIncludes.length > 0) {
    const spfEnforcement = dnsConfig?.spf === 'strict' ? '-all' : '~all';
    const spfContent = `"v=spf1 include:${spfIncludes.join(' include:')} ${spfEnforcement}"`;
    addDefault({ type: 'TXT', name: domain, content: spfContent, comment: 'SPF policy' });
  }

  // DMARC — report addresses (rua/ruf) only when configured
  const dmarcParts = ['v=DMARC1', `p=${dnsConfig?.dmarcPolicy || 'quarantine'}`];
  const reports = dnsConfig?.dmarcReports;
  if (reports?.rua?.length) {
    dmarcParts.push(`rua=${reports.rua.map((a) => `mailto:${a}`).join(',')}`);
  }
  if (reports?.ruf?.length) {
    dmarcParts.push(`ruf=${reports.ruf.map((a) => `mailto:${a}`).join(',')}`);
  }
  dmarcParts.push('pct=100');
  addDefault({
    type: 'TXT', name: `_dmarc.${domain}`,
    content: `"${dmarcParts.join('; ')}"`,
    comment: 'DMARC policy',
  });

  // BIMI — only when a logo URL is configured
  if (dnsConfig?.bimiLogo) {
    addDefault({
      type: 'TXT', name: `default._bimi.${domain}`,
      content: `"v=BIMI1; l=${dnsConfig.bimiLogo}"`,
      comment: 'BIMI logo',
    });
  }

  // SendGrid domain auth — only when the live read answered with the account's
  // values for this domain
  const sendgrid = dnsConfig?.sendgrid;
  if (sendgrid?.id && sendgrid?.whitelabel) {
    const sgHost = `u${sendgrid.id}.${sendgrid.whitelabel}.sendgrid.net`;
    addDefault({ type: 'CNAME', name: `emailauth.${domain}`, content: sgHost, proxied: false, comment: 'SendGrid email authentication' });
    addDefault({ type: 'CNAME', name: `${sendgrid.id}.${domain}`, content: 'sendgrid.net', proxied: false, comment: 'SendGrid URL branding' });
    // PROXIED, alone among the SendGrid records, as SendGrid serves NO certificate
    // for this host and every emailed link goes through it. But only ONCE
    // SendGrid says the branded link is valid: a proxied record never validates
    // (docs/manager/edge.md).
    addDefault({ type: 'CNAME', name: `emailurl.${domain}`, content: 'sendgrid.net', proxied: sendgrid.linkBrandingValid === true, comment: 'SendGrid URL tracking' });
    addDefault({ type: 'CNAME', name: `s1._domainkey.${domain}`, content: `s1.domainkey.${sgHost}`, proxied: false, comment: 'Sendgrid DKIM key' });
    addDefault({ type: 'CNAME', name: `s2._domainkey.${domain}`, content: `s2.domainkey.${sgHost}`, proxied: false, comment: 'Sendgrid DKIM key' });
  }

  return [...customRecords, ...defaultRecords];
}

// =============================================================================
// FIND OBSOLETE MX RECORDS
// =============================================================================

function findObsoleteMxRecords(existingRecords, domain, emailProvider = null) {
  const toDelete = [];

  // No pick says nothing about whose mail the existing MX carries: leave them
  if (!emailProvider) {
    return toDelete;
  }

  for (const record of existingRecords) {
    if (record.type !== 'MX') continue;
    if (record.name.toLowerCase() !== domain.toLowerCase()) continue;

    if (isOfOtherProvider(record, emailProvider)) {
      console.log(`      ${chalk.yellow('⚠')} Obsolete: MX ${chalk.cyan(record.name)} -> ${chalk.dim(record.content)} (wrong provider)`);
      toDelete.push(record);
    }
  }

  return toDelete;
}

// Whether a mail server is one of a provider in the registry that is not the picked one
function isOfOtherProvider(record, picked) {
  return Object.keys(DOMAIN_PROVIDERS.mailbox).some((provider) => provider !== picked && isOfProvider(record, provider));
}

// =============================================================================
// VALIDATE DYNAMIC RECORDS (warnings only)
// =============================================================================

function validateDynamicRecords(records, domain) {
  const apiSubdomain = `api.${domain}`;

  const apiCnameRecord = records.find((r) =>
    r.type === 'CNAME' && r.name.toLowerCase() === apiSubdomain.toLowerCase(),
  );
  if (!apiCnameRecord) {
    console.log(`      ${chalk.yellow('⚠')} Missing: CNAME ${chalk.cyan(`api.${domain}`)} (created by Firebase service)`);
  } else if (!apiCnameRecord.proxied) {
    console.log(`      ${chalk.yellow('⚠')} API CNAME not proxied (may need to enable after Firebase verification)`);
  }

  const hasAcmeChallenge = records.some((r) =>
    r.type === 'TXT' && r.name.toLowerCase().startsWith('_acme-challenge.api'),
  );
  if (!hasAcmeChallenge) {
    console.log(`      ${chalk.yellow('⚠')} Missing: TXT ${chalk.cyan(`_acme-challenge.api.${domain}`)} (created by Firebase service)`);
  }

  const hasHostingSite = records.some((r) => {
    if (r.type !== 'TXT' || r.name.toLowerCase() !== apiSubdomain.toLowerCase()) return false;
    const content = r.content.replace(/^"|"$/g, '');
    return content.toLowerCase().includes('hosting-site=');
  });
  if (!hasHostingSite) {
    console.log(`      ${chalk.yellow('⚠')} Missing: TXT ${chalk.cyan(`api.${domain}`)} hosting-site= (created by Firebase service)`);
  }
}

// =============================================================================
// DETERMINE COMMENT FOR EXISTING RECORD
// =============================================================================

function determineComment(record, domain) {
  const name = record.name.toLowerCase();
  const type = record.type.toLowerCase();
  const content = record.content.toLowerCase();

  if (type === 'a' && /^185\.199\.10[89]\.153$|^185\.199\.11[01]\.153$/.test(content)) {
    return 'GitHub Pages IP';
  }
  if (type === 'aaaa' && /^2606:50c0:800[0-3]::153$/.test(content)) {
    return 'GitHub Pages IP';
  }

  if (type === 'cname') {
    if (content.includes('sendgrid.net') && name.match(/^\d+\./)) return 'SendGrid URL branding';
    if (content.includes('.web.app') || content.includes('.firebaseapp.com')) return 'Firebase hosting domain verification (quick setup mode)';
    if (content.includes('sendgrid.net') && name.includes('emailauth')) return 'SendGrid email authentication';
    if (content.includes('sendgrid.net') && name.includes('emailurl')) return 'SendGrid URL tracking';
    if (name.includes('_domainkey') && content.includes('sendgrid.net')) return 'Sendgrid DKIM key';
    if (name.includes('www.') && content === domain) return 'Redirect www to root domain';
  }

  if (type === 'mx') {
    const mailbox = Object.values(DOMAIN_PROVIDERS.mailbox).find(({ mxDomain }) => content.includes(mxDomain));
    // Email Routing owns its MX records: an existing comment there is left as is
    if (mailbox) return mailbox.routing && record.comment ? record.comment : mailbox.label;
  }

  if (type === 'txt') {
    if (name.includes('_acme-challenge')) return 'Firebase hosting domain verification (advanced setup mode)';
    if (content.includes('hosting-site=')) return 'Firebase hosting domain verification (advanced setup mode)';
    if (name.includes('_bimi')) return 'BIMI logo';
    if (name.includes('_dmarc')) return 'DMARC policy';
    if (name.includes('_github') || name.includes('-gh-')) return 'GitHub domain verification';
    if (name.includes('_domainkey') && content.includes('k=rsa')) return 'Squarespace DKIM';
    if (content.includes('ahrefs-site-verification')) return 'Ahrefs domain verification';
    if (content.includes('google-site-verification')) return 'Google domain verification';
    if (content.includes('v=spf1')) return 'SPF policy';
  }

  return record.comment;
}

// =============================================================================
// FIX QUOTES ON TXT RECORDS
// =============================================================================

function fixQuotes(record) {
  if (record.type !== 'TXT') return record.content;
  const content = record.content;
  const startsWithQuote = content.startsWith('"');
  const endsWithQuote = content.endsWith('"');
  if (startsWithQuote && endsWithQuote) return content;
  let fixed = content;
  if (!startsWithQuote) fixed = `"${fixed}`;
  if (!endsWithQuote) fixed = `${fixed}"`;
  return fixed;
}

// =============================================================================
// ENFORCE SPF POLICY
// =============================================================================

function enforceSPF(record, content, brandConfig) {
  if (record.type !== 'TXT') return content;
  if (!content.toLowerCase().includes('v=spf1')) return content;

  const spfSetting = brandConfig?.edge?.providers?.cloudflare?.dns?.spf;
  if (!spfSetting) return content;

  const spfQualifiers = { strict: '-all', soft: '~all', neutral: '?all', pass: '+all' };
  const targetQualifier = spfQualifiers[spfSetting];
  if (!targetQualifier) return content;

  return content.replace(/([~\-+?])?all/g, targetQualifier);
}

// =============================================================================
// REORDER DMARC TAGS
// =============================================================================

// Stable rua ordering: configured report addresses first (in config order),
// everything else keeps its original position — so diffs don't churn on
// Cloudflare's arbitrary ordering (omega-manager hardcoded its own addresses
// here; the configured list is the general form)
function reorderRuaEmails(ruaValue, configuredRua = []) {
  const emails = ruaValue.split(',').map((e) => e.trim());
  if (configuredRua.length === 0) return emails.join(',');

  const ranked = emails.map((email, index) => {
    const rank = configuredRua.findIndex((addr) => email.toLowerCase().includes(addr.toLowerCase()));
    return { email, rank: rank === -1 ? configuredRua.length : rank, index };
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.map((r) => r.email).join(',');
}

function reorderDMARC(record, content, brandConfig) {
  if (record.type !== 'TXT') return content;
  if (!content.toLowerCase().includes('v=dmarc1')) return content;

  let dmarcContent = content;
  const hasQuotes = dmarcContent.startsWith('"') && dmarcContent.endsWith('"');
  if (hasQuotes) dmarcContent = dmarcContent.slice(1, -1);

  const tags = {};
  const tagPairs = dmarcContent.split(';').map((tag) => tag.trim()).filter(Boolean);
  for (const pair of tagPairs) {
    const [key, ...valueParts] = pair.split('=');
    if (key && valueParts.length > 0) {
      tags[key.trim()] = valueParts.join('=').trim();
    }
  }

  const dnsConfig = brandConfig?.edge?.providers?.cloudflare?.dns;
  const dmarcSetting = dnsConfig?.dmarcPolicy;
  if (dmarcSetting && ['none', 'quarantine', 'reject'].includes(dmarcSetting)) {
    tags.p = dmarcSetting;
  }

  if (tags.rua) {
    tags.rua = reorderRuaEmails(tags.rua, dnsConfig?.dmarcReports?.rua || []);
  }

  const orderedKeys = ['v', 'p', 'rua', 'ruf', 'pct', 'adkim', 'aspf', 'ri', 'fo', 'rf'];
  const parts = [];
  for (const key of orderedKeys) {
    if (tags[key] !== undefined) parts.push(`${key}=${tags[key]}`);
  }
  for (const key in tags) {
    if (!orderedKeys.includes(key)) parts.push(`${key}=${tags[key]}`);
  }

  let result = parts.join('; ');
  if (hasQuotes) result = `"${result}"`;
  return result;
}

// =============================================================================
// TXT IDENTITY
// =============================================================================

// Several TXT records live at one name, so name+type alone would match the apex
// SPF to a verification token and never create it. Policy records match by kind
// (their drift is enforceSPF's and reorderDMARC's job), the rest by content.
function txtKind(content = '') {
  const stripped = content.replace(/^"|"$/g, '');
  const lower = stripped.toLowerCase();
  if (lower.startsWith('v=spf1')) return 'spf';
  if (lower.startsWith('v=dmarc1')) return 'dmarc';
  if (lower.startsWith('v=bimi1')) return 'bimi';
  return stripped;
}

// =============================================================================
// DIFF RECORDS - main entry point used by ensure handler
// =============================================================================

// Several of these can share a name, so a wrong one goes and the right one is made
const ADDRESS_TYPES = ['A', 'AAAA'];

// The types that can stand several times at one name, each a value `content` carries whole
const VALUE_TYPES = [...ADDRESS_TYPES, 'MX', 'NS', 'PTR'];

/**
 * Whether the zone holds a required record.
 *
 * @param {object} required - The record omega wants
 * @param {object[]} staying - The zone's records without those that are about to go
 * @returns {boolean}
 */
function isThere(required, staying) {
  if (VALUE_TYPES.includes(required.type)) return isAmong(staying, required);
  if (required.type === 'TXT') {
    return staying.some((r) => placeOf(r) === placeOf(required) && txtKind(r.content) === txtKind(required.content));
  }

  // A name has one alias, and a wrong one is corrected in place. Any other type (a CAA, an
  // SRV) has its value in parts, which one line of config cannot be compared with
  return isPlaced(staying, required);
}

function diffRecords({ records, brandConfig, domain, isSubdomainProject, sendgrid = null, linkBrandingValid = false }) {
  let dnsConfig = brandConfig?.edge?.providers?.cloudflare?.dns;

  if (!dnsConfig && !isSubdomainProject) {
    return null;
  }

  // SendGrid's live facts ride in beside the config. The key is REPLACED, never
  // merged: a `sendgrid` block left behind in a config layer must never build
  // the records the live read just declined to.
  if (dnsConfig) {
    dnsConfig = { ...dnsConfig, sendgrid: sendgrid ? { ...sendgrid, linkBrandingValid } : undefined };
  }

  // For subdomain projects, filter records to only those belonging to this subdomain
  let relevantRecords = records;
  if (isSubdomainProject) {
    relevantRecords = records.filter((r) => {
      const name = r.name.toLowerCase();
      const subDomain = domain.toLowerCase();
      return name === subDomain || name.endsWith(`.${subDomain}`);
    });
  }

  const emailProvider = resolveEmailProvider(brandConfig);
  const requiredRecords = buildRequiredRecords(domain, dnsConfig, isSubdomainProject, emailProvider);

  // What goes comes first: a record that is about to go does not count as there, so the
  // right one is made in the same run. A record omega requires never goes.
  const surplus = relevantRecords.filter((r) => !isAmong(requiredRecords, r));
  const going = isSubdomainProject ? [] : findObsoleteMxRecords(surplus, domain, emailProvider);

  for (const existing of surplus) {
    if (!ADDRESS_TYPES.includes(existing.type) || !isPlaced(requiredRecords, existing)) continue;
    console.log(`      ${chalk.dim('·')} Replace: ${chalk.cyan(`${existing.type} ${existing.name}`)} (${chalk.dim(existing.content)} not in config)`);
    going.push(existing);
  }

  const staying = relevantRecords.filter((r) => !going.includes(r));

  // A mail server that config does not name and that is not the picked provider's stays. omega
  // adds none of its own beside it, while one the brand writes in dns.records is made
  const customRecords = buildCustomRecords(domain, dnsConfig);
  const foreign = surplus.filter((r) => r.type === 'MX' && staying.includes(r) && isPlaced(requiredRecords, r)
    && !isOfProvider(r, emailProvider));

  // What cannot stand beside a record the brand writes goes with the write that makes the
  // brand's. A record of omega's own takes nothing away, and where config asks for both kinds
  // at one name nothing goes, so Cloudflare's refusal says it
  const swaps = new Map();
  const blockersOf = (required) => {
    const blockers = relevantRecords.filter((r) => r.type !== required.type && excludes(required.type, r.type) && bare(r.name) === bare(required.name));
    return isAmong(customRecords, required) && !blockers.some((r) => isPlaced(requiredRecords, r)) ? blockers : [];
  };

  const toCreate = [];
  const skipped = [];
  const configOverrides = [];

  for (const required of requiredRecords) {
    const there = isThere(required, staying);
    if (!there && required.type === 'MX' && isPlaced(foreign, required) && !isAmong(customRecords, required)) {
      skipped.push(required);
    } else if (!there) {
      console.log(`      ${chalk.yellow('⚠')} Missing: ${chalk.cyan(`${required.type} ${required.name}`)}`);
      const deletes = blockersOf(required);
      const name = bare(required.name);
      if (deletes.length === 0) {
        toCreate.push(required);
      } else if (swaps.has(name)) {
        swaps.get(name).posts.push(required);
      } else {
        swaps.set(name, { deletes, posts: [required] });
      }
    } else if (required.type === 'CNAME') {
      const existing = staying.find((r) => placeOf(r) === placeOf(required));
      const contentDiff = !sameRecord(existing, required);
      const proxiedDiff = required.proxied !== undefined && existing.proxied !== required.proxied;
      if (contentDiff || proxiedDiff) {
        const reasons = [];
        if (contentDiff) reasons.push(`${chalk.dim(existing.content)} => ${chalk.cyan(required.content)}`);
        if (proxiedDiff) reasons.push(`proxied: ${existing.proxied} => ${required.proxied}`);
        console.log(`      ${chalk.dim('·')} Override: ${chalk.cyan(`${required.type} ${required.name}`)} (${reasons.join(', ')})`);
        configOverrides.push({
          ...existing,
          content: contentDiff ? required.content : existing.content,
          comment: required.comment || existing.comment,
          proxied: required.proxied !== undefined ? required.proxied : existing.proxied,
        });
      }
    }
  }

  // The old provider's servers go only with the new ones there: without either, all mail
  // would go to the one omega does not know
  const heldBack = going.filter((r) => isPlaced(skipped, r));
  const toDelete = going.filter((r) => !heldBack.includes(r));

  const toSwap = [...swaps.values()];
  const swappedOut = toSwap.flatMap(({ deletes }) => deletes);
  for (const existing of swappedOut) {
    console.log(`      ${chalk.dim('·')} Replace: ${chalk.cyan(`${existing.type} ${existing.name}`)} (${chalk.dim(existing.content)} cannot stand beside config's record)`);
  }

  const toUpdate = [...configOverrides];
  const overrideIds = new Set(configOverrides.map((r) => r.id));

  for (const existing of staying) {
    if (overrideIds.has(existing.id) || swappedOut.includes(existing)) continue;

    const newComment = determineComment(existing, domain);
    let newContent = fixQuotes(existing);

    if (!isSubdomainProject) {
      newContent = enforceSPF(existing, newContent, brandConfig);
      newContent = reorderDMARC(existing, newContent, brandConfig);
    }

    // An alias's proxy is settled above, and Cloudflare proxies no other type
    const expectedProxied = ADDRESS_TYPES.includes(existing.type)
      ? requiredRecords.find((r) => sameRecord(r, existing))?.proxied
      : undefined;
    const proxiedChanged = expectedProxied !== undefined && existing.proxied !== expectedProxied;

    const commentChanged = newComment !== existing.comment;
    const contentChanged = newContent !== existing.content;

    if (commentChanged || contentChanged || proxiedChanged) {
      const changes = [];
      if (commentChanged) changes.push(`comment: "${existing.comment || ''}" => "${newComment}"`);
      if (contentChanged) changes.push('content changed');
      if (proxiedChanged) changes.push(`proxied: ${existing.proxied} => ${expectedProxied}`);
      console.log(`      ${chalk.dim('·')} Update: ${chalk.cyan(`${existing.type} ${existing.name}`)} (${changes.join(', ')})`);
      toUpdate.push({
        ...existing,
        comment: newComment,
        content: newContent,
        ...(proxiedChanged && { proxied: expectedProxied }),
      });
    }
  }

  if (!isSubdomainProject) {
    validateDynamicRecords(relevantRecords, domain);
  }

  if ([toCreate, toUpdate, toDelete, toSwap, foreign].every((list) => list.length === 0)) {
    return null;
  }

  return {
    toCreate,
    toUpdate,
    toDelete,
    ...(toSwap.length > 0 ? { toSwap } : {}),
    ...(foreign.length > 0 ? { foreign, heldBack } : {}),
  };
}

// Whether a mail server is one of a provider's
function isOfProvider(record, provider) {
  const ownDomain = DOMAIN_PROVIDERS.mailbox[provider]?.mxDomain;
  return Boolean(ownDomain) && record.content.toLowerCase().includes(ownDomain);
}

/**
 * The mail servers of the domain that are not the picked provider's: those the zone holds,
 * and those the brand writes in dns.records, whether the zone holds them yet or not.
 *
 * @param {object[]} records - The zone's records
 * @param {object} brand - `brandConfig` and the brand's `domain`, and `dryRun`: the `dns-records`
 *   step then only planned to delete the servers of an earlier provider, so they do not count
 * @returns {object[]} Each server once, none while no provider is picked
 */
function otherMailServers(records, { brandConfig, domain, dryRun = false }) {
  const provider = resolveEmailProvider(brandConfig);
  if (!provider) return [];

  const held = dryRun ? records.filter((r) => !isOfOtherProvider(r, provider)) : records;
  const servers = [...held, ...buildCustomRecords(domain, brandConfig?.edge?.providers?.cloudflare?.dns)]
    .filter((r) => r.type === 'MX' && bare(r.name) === bare(domain) && !isOfProvider(r, provider));

  return servers.filter((r, index) => servers.findIndex((other) => sameRecord(other, r)) === index);
}

module.exports = {
  buildRequiredRecords,
  findObsoleteMxRecords,
  validateDynamicRecords,
  determineComment,
  fixQuotes,
  enforceSPF,
  reorderDMARC,
  placeOf,
  otherMailServers,
  diffRecords,
};
