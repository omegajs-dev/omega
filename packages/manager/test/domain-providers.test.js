/**
 * domain-providers.test.js: the ONE registry of the domain role's providers,
 * registrars and mailbox providers alike.
 *
 * The registry's members are pinned to the names the strict config schema
 * accepts, so a provider added on one side only fails here; and each mailbox
 * provider's records are pinned as literal values, so the registry that
 * builds them cannot drift them.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');

const { SHARED_SCHEMA, undeclaredPaths } = require('@omega.js/config');
const { DOMAIN_PROVIDERS } = require('../src/services/domain/lib/providers.js');
const { buildRequiredRecords, findObsoleteMxRecords, determineComment } = require('../src/services/edge/lib/dns-records-helpers.js');

const DOMAIN = 'example.com';

// The provider names the schema declares one row each under a providers block
function schemaNames(block) {
  return SHARED_SCHEMA
    .map((rule) => rule.path)
    .filter((path) => path.startsWith(`${block}.`))
    .map((path) => path.slice(block.length + 1))
    .filter((name) => !name.includes('.'))
    .sort();
}

function withProvider(block, name) {
  const config = {};
  const keys = block.split('.');
  keys.reduce((node, key) => (node[key] = {}), config)[name] = {};
  return config;
}

// An apex MX of each registry provider, plus one no provider serves
const EXISTING_MX = [
  { id: 'a', type: 'MX', name: DOMAIN, content: 'mx3.mailgun.org' },
  { id: 'b', type: 'MX', name: DOMAIN, content: 'mx1.privateemail.com' },
  { id: 'c', type: 'MX', name: DOMAIN, content: 'route9.mx.cloudflare.net' },
  { id: 'd', type: 'MX', name: DOMAIN, content: 'aspmx.l.google.com' },
];

describe('domain-providers', () => {
  for (const [role, block] of [['registrar', 'domain.providers'], ['mailbox', 'domain.email.providers']]) {
    test(`the ${role} registry is exactly the set the schema accepts at ${block}`, () => {
      expect(Object.keys(DOMAIN_PROVIDERS[role]).sort()).toStrictEqual(schemaNames(block));
      for (const name of Object.keys(DOMAIN_PROVIDERS[role])) {
        expect(undeclaredPaths(withProvider(block, name)), `${block}.${name} loads`).toStrictEqual([]);
      }
      expect(undeclaredPaths(withProvider(block, 'unlisted'))).toStrictEqual([`${block}.unlisted`]);
    });
  }

  test('each mailbox provider builds its own MX and SPF include', () => {
    const mx = (provider) => buildRequiredRecords(DOMAIN, {}, false, provider)
      .filter((r) => r.type === 'MX')
      .map((r) => [r.content, r.priority, r.comment]);
    const spf = (provider) => buildRequiredRecords(DOMAIN, {}, false, provider)
      .find((r) => r.type === 'TXT' && r.content.includes('v=spf1'))?.content;

    expect(mx('squarespace')).toStrictEqual([
      ['mxa.mailgun.org', 10, 'Squarespace email forwarding'],
      ['mxb.mailgun.org', 10, 'Squarespace email forwarding'],
    ]);
    expect(mx('privateemail')).toStrictEqual([
      ['mx1.privateemail.com', 10, 'Private email forwarding (Namecheap)'],
      ['mx2.privateemail.com', 10, 'Private email forwarding (Namecheap)'],
    ]);
    expect(mx('cloudflare')).toStrictEqual([
      ['route1.mx.cloudflare.net', 36, 'Cloudflare Email Routing'],
      ['route2.mx.cloudflare.net', 4, 'Cloudflare Email Routing'],
      ['route3.mx.cloudflare.net', 24, 'Cloudflare Email Routing'],
    ]);
    expect(mx(null)).toStrictEqual([]);

    expect(spf('squarespace')).toBe('"v=spf1 include:mailgun.org ~all"');
    expect(spf('privateemail')).toBe('"v=spf1 include:spf.privateemail.com ~all"');
    expect(spf('cloudflare')).toBe('"v=spf1 include:_spf.mx.cloudflare.net ~all"');
    expect(spf(null)).toBe(undefined);
  });

  test('with no mailbox provider picked, no MX record is obsolete', () => {
    expect(findObsoleteMxRecords(EXISTING_MX, DOMAIN, null)).toStrictEqual([]);
  });

  test("an MX record of another mailbox provider is obsolete, the chosen one's is kept", () => {
    const obsolete = (provider) => findObsoleteMxRecords(EXISTING_MX, DOMAIN, provider).map((r) => r.id);

    expect(obsolete('squarespace')).toStrictEqual(['b', 'c']);
    expect(obsolete('privateemail')).toStrictEqual(['a', 'c']);
    expect(obsolete('cloudflare')).toStrictEqual(['a', 'b']);
  });

  test('an existing MX record is labelled by the mailbox provider that serves it', () => {
    const label = (content, comment = 'kept') => determineComment({ type: 'MX', name: DOMAIN, content, comment }, DOMAIN);

    expect(label('mxb.mailgun.org')).toBe('Squarespace email forwarding');
    expect(label('mx2.privateemail.com')).toBe('Private email forwarding (Namecheap)');
    expect(label('aspmx.l.google.com')).toBe('kept');

    // Email Routing's own records keep the comment they carry; only a bare one is labelled
    expect(label('route2.mx.cloudflare.net')).toBe('kept');
    expect(label('route2.mx.cloudflare.net', '')).toBe('Cloudflare Email Routing');
    expect(label('route2.mx.cloudflare.net', null)).toBe('Cloudflare Email Routing');
  });
});
