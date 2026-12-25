/**
 * Ensure SendGrid domain authentication for the brand's domain: made when it is missing
 * (automatic_security, so three CNAMEs), its records written, and confirmed by SendGrid,
 * all through lib/dns-sync.js.
 *
 * A valid authentication is converged proof. One SendGrid has not confirmed yet waits for
 * the DNS, so the step warns and the rerun converges.
 */
const chalk = require('chalk').default;
const { change } = require('../../../lib/change.js');
const { ensureSendGridEntry } = require('../lib/dns-sync.js');

const SUBDOMAIN = 'emailauth';

// The record set automatic_security returns
const RECORD_KEYS = ['mail_cname', 'dkim1', 'dkim2'];

module.exports = async function ensureDomainAuth(context) {
  const { sendgridApi: api, domain } = context;

  // === READ: is the domain already authenticated and valid? ===
  const domains = await api.getAuthenticatedDomains();
  const found = domains.find((d) => d.domain === domain);

  if (found?.valid) {
    console.log(`      ${chalk.green('✓')} Domain ${chalk.cyan(domain)} authenticated`);
    return { output: { domainAuth: { id: found.id, valid: true } } };
  }

  const domainAuth = await ensureSendGridEntry(context, {
    found,
    make: () => change(context, {
      what: `authenticate the domain ${domain} at SendGrid`,
      write: () => api.authenticateDomain(domain, SUBDOMAIN),
    }),
    recordKeys: RECORD_KEYS,
    validate: (id) => api.validateDomain(id),
    isValid: (answer) => Boolean(answer?.validation_results
      && Object.values(answer.validation_results).every((record) => record.valid)),
  });
  if (!domainAuth) return;

  if (!domainAuth.valid) {
    return { status: 'warned', reason: 'domain validation pending: DNS is still propagating', output: { domainAuth } };
  }

  console.log(`      ${chalk.green('✓')} Domain ${chalk.cyan(domain)} validated`);
  return { output: { domainAuth } };
};
