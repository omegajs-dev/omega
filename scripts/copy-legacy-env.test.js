/**
 * copy-legacy-env tests: key selection, the idempotent copy plan written in
 * the one KEY="value" form (quoted multi-line values included), and the
 * no-value-leak guarantee.
 * Run: node --test scripts/copy-legacy-env.test.js
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const dotenv = require('dotenv');

const { KEY_GROUPS, selectKeys, planCopy, parseArgs } = require('./copy-legacy-env.js');

const SOURCE = [
  '# legacy secrets',
  'CLOUDFLARE_TOKEN=cf-secret-123',
  'SENDGRID_API_KEY="sg-secret"',
  'MULTILINE_KEY="line one',
  'line two"',
  '',
  'NAMECHEAP_API_KEY=nc-secret',
  'NAMECHEAP_USERNAME=ian',
].join('\n');

describe('copy-legacy-env', () => {
  test('selectKeys: core by default, groups add, --only wins', () => {
    expect(selectKeys({})).toStrictEqual(KEY_GROUPS.core);
    expect(selectKeys({ include: 'signing' }).includes('APPLE_TEAM_ID')).toBeTruthy();
    expect(selectKeys({ include: 'signing,stores' }).includes('CHROME_CLIENT_ID')).toBeTruthy();
    expect(selectKeys({ only: 'CLOUDFLARE_TOKEN, GH_TOKEN' })).toStrictEqual(['CLOUDFLARE_TOKEN', 'GH_TOKEN']);
    expect(() => selectKeys({ include: 'payment' })).toThrow(/Unknown group/);
  });

  test('planCopy: copies missing, keeps existing, reports absent-in-source', () => {
    const dest = 'GOOGLE_CLIENT_ID=existing\nCLOUDFLARE_TOKEN=old-token\n';
    const plan = planCopy(SOURCE, dest, ['CLOUDFLARE_TOKEN', 'SENDGRID_API_KEY', 'BEEHIIV_API_KEY']);

    const byKey = Object.fromEntries(plan.actions.map((a) => [a.key, a.action]));
    expect(byKey.CLOUDFLARE_TOKEN).toBe('kept');
    expect(byKey.SENDGRID_API_KEY).toBe('copied');
    expect(byKey.BEEHIIV_API_KEY).toBe('missing');

    expect(plan.changed).toBeTruthy();
    expect(plan.content.includes('CLOUDFLARE_TOKEN=old-token')).toBeTruthy(); // untouched
    expect(plan.content.includes('SENDGRID_API_KEY="sg-secret"')).toBeTruthy();
  });

  test('planCopy: --force replaces in place, no duplicate key lines', () => {
    const dest = 'CLOUDFLARE_TOKEN=old-token\nOTHER=x\n';
    const plan = planCopy(SOURCE, dest, ['CLOUDFLARE_TOKEN'], { force: true });

    expect(plan.actions[0].action).toBe('replaced');
    expect(plan.content).toBe('CLOUDFLARE_TOKEN="cf-secret-123"\nOTHER=x\n');
    expect(plan.content.match(/CLOUDFLARE_TOKEN=/g).length).toBe(1);
  });

  test('planCopy: fully-satisfied destination is a no-op (idempotent)', () => {
    const dest = 'CLOUDFLARE_TOKEN=already\n';
    const plan = planCopy(SOURCE, dest, ['CLOUDFLARE_TOKEN']);
    expect(plan.changed).toBe(false);
    expect(plan.content).toBe(dest);
  });

  test('multi-line values copy as one line that reads back whole', () => {
    const plan = planCopy(SOURCE, '', ['MULTILINE_KEY']);
    expect(plan.content).toBe('MULTILINE_KEY="line one\\nline two"\n');
    expect(dotenv.parse(plan.content).MULTILINE_KEY).toBe('line one\nline two');
  });

  test('planCopy: an empty source value is not there to copy', () => {
    const plan = planCopy('CLOUDFLARE_TOKEN=""\n', 'CLOUDFLARE_TOKEN="real"\n', ['CLOUDFLARE_TOKEN'], { force: true });
    expect(plan.actions[0].action).toBe('missing');
    expect(plan.changed).toBe(false);
  });

  test('planCopy: --force copies $ patterns in a secret literally', () => {
    const source = 'CLOUDFLARE_TOKEN="a$$b"\nSENDGRID_API_KEY="c$&d"\n';
    const dest = 'CLOUDFLARE_TOKEN="old-token"\nSENDGRID_API_KEY="old-key"\n';
    const plan = planCopy(source, dest, ['CLOUDFLARE_TOKEN', 'SENDGRID_API_KEY'], { force: true });

    const read = dotenv.parse(plan.content);
    expect(read.CLOUDFLARE_TOKEN).toBe('a$$b');
    expect(read.SENDGRID_API_KEY).toBe('c$&d');
  });

  test('planCopy: a # KEY="" placeholder takes the value on its own line', () => {
    const dest = '# CLOUDFLARE_TOKEN=""\nOTHER="x"\n';
    const plan = planCopy(SOURCE, dest, ['CLOUDFLARE_TOKEN']);

    expect(plan.actions[0].action).toBe('copied');
    expect(plan.content).toBe('CLOUDFLARE_TOKEN="cf-secret-123"\nOTHER="x"\n');
  });

  test('planCopy: an empty destination value never claims the key', () => {
    const plan = planCopy(SOURCE, 'CLOUDFLARE_TOKEN=""\n', ['CLOUDFLARE_TOKEN']);

    expect(plan.actions[0].action).toBe('copied');
    expect(plan.content).toBe('CLOUDFLARE_TOKEN="cf-secret-123"\n');
  });

  test('planCopy: a source value envLine refuses throws naming the key', () => {
    const source = "CLOUDFLARE_TOKEN='a\\nb'\n";
    expect(() => planCopy(source, '', ['CLOUDFLARE_TOKEN'])).toThrow(/CLOUDFLARE_TOKEN/);
  });

  test('parseArgs: defaults + every flag form', () => {
    const args = parseArgs(['--brand=brands/x', '--force', '--dry-run', '--include=signing', '--source=/tmp/e']);
    expect(args.brand).toBe('brands/x');
    expect(args.force).toBe(true);
    expect(args.dryRun).toBe(true);
    expect(args.include).toBe('signing');
    expect(args.source).toBe('/tmp/e');
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown argument/);

    const defaults = parseArgs([]);
    expect(defaults.brand).toBe('brands/playground-omega');
    expect(defaults.source).toMatch(/omega-manager\/\.env$/);
  });

  test('action labels never include values — only key names reach stdout', () => {
    // The printing path only ever interpolates ACTION_LABELS[action] and key;
    // this guards the plan structure that feeds it: actions carry key+action
    // ONLY, no value field to leak.
    const plan = planCopy(SOURCE, '', ['CLOUDFLARE_TOKEN']);
    expect(Object.keys(plan.actions[0]).sort()).toStrictEqual(['action', 'key']);
  });
});
