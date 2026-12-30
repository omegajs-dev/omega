/**
 * Test: Email validation library (libraries/email/validation.js)
 * Unit tests for format, local part, disposable domain, corporate domain, typo domain, DNS, and mailbox checks
 *
 * Format, local part, disposable, corporate, and typo tests always run (free, sync, offline-safe).
 * DNS negative tests against live DNS require TEST_EXTENDED_MODE; the two against a loopback DNS server always run.
 * Mailbox verification tests require TEST_EXTENDED_MODE + NEVERBOUNCE_API_KEY or ZEROBOUNCE_API_KEY.
 */
const dgram = require('node:dgram');
const dns = require('node:dns');
const { validate, isDisposable, isCorporate, DEFAULT_CHECKS, ALL_CHECKS } = require('../../../dist/omega/libraries/email/validation.js');
const assert = require('node:assert/strict');
const { describe, test, ownEnv, captureConsole } = require('@omega.js/backend/test');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');
const { frontsOf, assertNoneHolds } = require('../../lib/_request-lines.js');

const HAS_MAILBOX_API_KEY = !!(process.env.NEVERBOUNCE_API_KEY || process.env.ZEROBOUNCE_API_KEY);

// DNS response codes the loopback server answers with.
const RCODE_SERVFAIL = 2;
const RCODE_NXDOMAIN = 3;

/**
 * A DNS reply to `query`: its own id and question, no records, and `rcode`.
 * @param {Buffer} query - The raw query packet.
 * @param {number} rcode - The response code to answer with.
 * @returns {Buffer} The reply packet.
 */
function dnsReply(query, rcode) {
  let end = 12;
  while (query[end] !== 0) end += query[end] + 1;
  // The root label's zero byte, then QTYPE and QCLASS.
  end += 5;

  const reply = Buffer.from(query.subarray(0, end));
  // QR and RA set; opcode and RD echoed from the query.
  reply.writeUInt16BE(0x8000 | (query.readUInt16BE(2) & 0x7900) | 0x0080 | rcode, 2);
  reply.writeUInt16BE(1, 4);
  reply.writeUInt16BE(0, 6);
  reply.writeUInt16BE(0, 8);
  reply.writeUInt16BE(0, 10);
  return reply;
}

/**
 * Start a real DNS server on loopback that answers every query with `rcode`, and
 * point node's resolver at it until the case ends.
 * @param {object} t - The case's context, whose `after` restores the resolver and closes the server.
 * @param {number} rcode - The response code every query gets.
 * @returns {Promise<void>} Resolves once the server listens and the resolver points at it.
 */
async function pointDnsAtServerAnswering(t, rcode) {
  const socket = dgram.createSocket('udp4');
  socket.on('message', (query, from) => socket.send(dnsReply(query, rcode), from.port, from.address));
  await new Promise((resolve) => socket.bind(0, '127.0.0.1', resolve));

  const servers = dns.getServers();
  t.after(async () => {
    dns.setServers(servers);
    await new Promise((resolve) => socket.close(resolve));
  });
  dns.setServers([`127.0.0.1:${socket.address().port}`]);
}

describe('Email validation', () => {
  // --- Format checks ---
  test('format-valid-email-passes', async () => {
    const result = await validate('rachel.greene@gmail.com');

    assert.strictEqual(result.valid, true, 'Valid email should pass');
    assert.strictEqual(result.checks.format.valid, true, 'Format check should pass');
  });

  test('format-no-at-sign-fails', async () => {
    const result = await validate('not-a-valid-email');

    assert.strictEqual(result.valid, false, 'Missing @ should fail');
    assert.strictEqual(result.checks.format.valid, false, 'Format check should fail');
  });

  test('format-no-domain-fails', async () => {
    const result = await validate('user@');

    assert.strictEqual(result.valid, false, 'Missing domain should fail');
    assert.strictEqual(result.checks.format.valid, false, 'Format check should fail');
  });

  test('format-empty-string-fails', async () => {
    const result = await validate('');

    assert.strictEqual(result.valid, false, 'Empty string should fail');
    assert.strictEqual(result.checks.format.valid, false, 'Format check should fail');
  });

  test('format-spaces-fails', async () => {
    const result = await validate('user name@gmail.com');

    assert.strictEqual(result.valid, false, 'Spaces should fail');
    assert.strictEqual(result.checks.format.valid, false, 'Format check should fail');
  });

  // --- Local part checks ---
  test('localpart-test-blocked', async () => {
    const result = await validate('test@gmail.com');

    assert.strictEqual(result.valid, false, '"test" local part should be blocked');
    assert.strictEqual(result.checks.localPart.blocked, true, 'Should be flagged as blocked');
    assert.strictEqual(result.checks.localPart.localPart, 'test', 'Should include the local part');
  });

  test('localpart-noreply-blocked', async () => {
    const result = await validate('noreply@company.com');

    assert.strictEqual(result.valid, false, '"noreply" local part should be blocked');
    assert.strictEqual(result.checks.localPart.blocked, true, 'Should be flagged as blocked');
  });

  test('localpart-admin-allowed', async () => {
    const result = await validate('admin@company.com');

    assert.strictEqual(result.valid, true, '"admin" local part should be allowed (team/role address)');
    assert.strictEqual(result.checks.localPart.valid, true, 'localPart check should pass');
  });

  test('localpart-all-numeric-allowed', async () => {
    // All-numeric local parts are legitimate (QQ emails like 1549482839@qq.com,
    // student IDs): the ^\d+$ pattern was removed in v5.5.6 after NeverBounce
    // confirmed real users were being blocked.
    const result = await validate('123456@gmail.com');

    assert.strictEqual(result.valid, true, 'All-numeric local part should be allowed');
    assert.strictEqual(result.checks.localPart.valid, true, 'localPart check should pass');
  });

  test('localpart-repeating-chars-blocked', async () => {
    const result = await validate('aaaa@gmail.com');

    assert.strictEqual(result.valid, false, 'Repeating chars should be blocked');
    assert.strictEqual(result.checks.localPart.blocked, true, 'Should be flagged as blocked');
  });

  test('localpart-keyboard-walk-blocked', async () => {
    const result = await validate('asdf@gmail.com');

    assert.strictEqual(result.valid, false, 'Keyboard walk should be blocked');
    assert.strictEqual(result.checks.localPart.blocked, true, 'Should be flagged as blocked');
  });

  test('localpart-test-prefix-blocked', async () => {
    const result = await validate('test.user@gmail.com');

    assert.strictEqual(result.valid, false, '"test." prefix should be blocked');
    assert.strictEqual(result.checks.localPart.blocked, true, 'Should be flagged as blocked');
  });

  test('localpart-letter-plus-numbers-allowed', async () => {
    // Short letter + numbers local parts are legitimate (real Gmail users like
    // mi1925973, hk9526802): the ^[a-z]{1,2}\d+$ pattern was removed in v5.5.6
    // after NeverBounce confirmed real users were being blocked.
    const result = await validate('a123@gmail.com');

    assert.strictEqual(result.valid, true, 'Single letter + numbers should be allowed');
    assert.strictEqual(result.checks.localPart.valid, true, 'localPart check should pass');
  });

  test('localpart-plus-suffix-stripped-before-check', async () => {
    // "test+something" → strips to "test" → blocked
    const result = await validate('test+newsletter@gmail.com');

    assert.strictEqual(result.valid, false, '"test+suffix" should still be blocked (strips +suffix first)');
    assert.strictEqual(result.checks.localPart.blocked, true, 'Should be blocked after stripping suffix');
  });

  test('localpart-backend-suffix-allowed-on-real-names', async () => {
    // "rachel.greene+bem" → strips to "rachel.greene" → allowed
    const result = await validate('rachel.greene+bem@gmail.com');

    assert.strictEqual(result.valid, true, 'Real name with +bem suffix should pass');
    assert.strictEqual(result.checks.localPart.valid, true, 'Local part check should pass');
  });

  test('localpart-real-name-passes', async () => {
    const result = await validate('john.smith@company.com');

    assert.strictEqual(result.valid, true, 'Real name should pass');
    assert.strictEqual(result.checks.localPart.valid, true, 'Local part check should pass');
  });

  test('localpart-single-real-name-passes', async () => {
    const result = await validate('rachel@company.com');

    assert.strictEqual(result.valid, true, 'Single real name should pass');
    assert.strictEqual(result.checks.localPart.valid, true, 'Local part check should pass');
  });

  // --- Disposable domain checks ---
  test('disposable-mailinator-blocked', async () => {
    const result = await validate('rachel.greene@mailinator.com');

    assert.strictEqual(result.valid, false, 'Mailinator should be invalid');
    assert.strictEqual(result.checks.disposable.blocked, true, 'Should be flagged as blocked');
    assert.strictEqual(result.checks.disposable.domain, 'mailinator.com', 'Should include blocked domain');
  });

  test('disposable-guerrillamail-blocked', async () => {
    const result = await validate('rachel.greene@guerrillamail.com');

    assert.strictEqual(result.valid, false, 'GuerrillaMail should be invalid');
    assert.strictEqual(result.checks.disposable.blocked, true, 'Should be flagged as blocked');
  });

  test('disposable-tempmail-blocked', async () => {
    const result = await validate('rachel.greene@temp-mail.org');

    assert.strictEqual(result.valid, false, 'temp-mail.org should be invalid');
    assert.strictEqual(result.checks.disposable.blocked, true, 'Should be flagged as blocked');
  });

  test('valid-gmail-passes-disposable', async () => {
    const result = await validate('rachel.greene@gmail.com');

    assert.strictEqual(result.valid, true, 'Gmail should be valid');
    assert.strictEqual(result.checks.disposable.valid, true, 'Should pass disposable check');
    assert.strictEqual(result.checks.disposable.blocked, false, 'Should not be blocked');
  });

  test('valid-custom-domain-passes', async () => {
    const result = await validate('rachel.greene@acme.test');

    assert.strictEqual(result.valid, true, 'Custom domain should be valid');
    assert.strictEqual(result.checks.disposable.valid, true, 'Should pass disposable check');
  });

  // --- Corporate / social-media domain checks ---
  test('corporate-meta-blocked', async () => {
    const result = await validate('rachel.greene@meta.com');

    assert.strictEqual(result.valid, false, 'meta.com should be blocked');
    assert.strictEqual(result.checks.corporate.blocked, true, 'Should be flagged as blocked');
    assert.strictEqual(result.checks.corporate.domain, 'meta.com', 'Should include blocked domain');
    assert.strictEqual(result.checks.corporate.reason, 'Corporate/social-media domain', 'Should have human-readable reason');
  });

  test('corporate-instagram-blocked', async () => {
    const result = await validate('rachel.greene@instagram.com');

    assert.strictEqual(result.valid, false, 'instagram.com should be blocked');
    assert.strictEqual(result.checks.corporate.blocked, true, 'Should be flagged as blocked');
  });

  test('corporate-soundcloud-blocked', async () => {
    const result = await validate('user@soundcloud.com');

    assert.strictEqual(result.valid, false, 'soundcloud.com should be blocked');
    assert.strictEqual(result.checks.corporate.blocked, true, 'Should be flagged as blocked');
  });

  test('corporate-gmail-allowed', async () => {
    const result = await validate('rachel.greene@gmail.com');

    assert.strictEqual(result.valid, true, 'gmail.com should NOT be flagged as corporate');
    assert.strictEqual(result.checks.corporate.valid, true, 'Corporate check should pass');
    assert.strictEqual(result.checks.corporate.blocked, false, 'Should not be blocked');
  });

  test('corporate-runs-before-localpart', async () => {
    // "test@meta.com" would be blocked by BOTH corporate and localPart;
    // corporate runs first, so we should see corporate (not localPart) in the result.
    const result = await validate('test@meta.com');

    assert.strictEqual(result.valid, false, 'Should be blocked');
    assert.strictEqual(result.checks.corporate.blocked, true, 'Corporate should be the failure reason');
    assert.strictEqual(result.checks.localPart, undefined, 'localPart should not run after corporate fails');
  });

  test('corporate-can-be-skipped-via-checks-option', async () => {
    // Allow a caller to bypass the corporate check (e.g., during signup, where Meta employees are real users)
    const result = await validate('rachel.greene@meta.com', { checks: ['format', 'disposable', 'localPart'] });

    assert.strictEqual(result.valid, true, 'Without corporate check, meta.com should pass');
    assert.strictEqual(result.checks.corporate, undefined, 'corporate should not run');
  });

  // --- Typo domain checks ---
  test('typo-gamil-blocked', async () => {
    const result = await validate('rachel.greene@gamil.com');

    assert.strictEqual(result.valid, false, 'gamil.com should be blocked as a typo of gmail.com');
    assert.strictEqual(result.checks.typo.valid, false, 'Typo check should fail');
    assert.strictEqual(result.checks.typo.matchedPrefix, 'gamil.', 'Should report the matched prefix');
    assert.strictEqual(result.checks.typo.reason, 'Likely misspelled domain', 'Should have human-readable reason');
  });

  test('typo-gmail-con-blocked', async () => {
    const result = await validate('rachel.greene@gmail.con');

    assert.strictEqual(result.valid, false, 'gmail.con should be blocked as a typo TLD');
    assert.strictEqual(result.checks.typo.valid, false, 'Typo check should fail');
  });

  test('typo-correct-domains-pass', async () => {
    const gmail = await validate('rachel.greene@gmail.com');
    const hotmail = await validate('rachel.greene@hotmail.com');

    assert.strictEqual(gmail.valid, true, 'gmail.com should pass');
    assert.strictEqual(gmail.checks.typo.valid, true, 'Typo check should pass for gmail.com');
    assert.strictEqual(hotmail.valid, true, 'hotmail.com should pass');
    assert.strictEqual(hotmail.checks.typo.valid, true, 'Typo check should pass for hotmail.com');
  });

  // --- isCorporate helper ---
  test('isCorporate-social-domain-detected', async () => {
    assert.strictEqual(isCorporate('user@meta.com'), true, 'meta.com should be corporate');
    assert.strictEqual(isCorporate('user@instagram.com'), true, 'instagram.com should be corporate');
    assert.strictEqual(isCorporate('user@soundcloud.com'), true, 'soundcloud.com should be corporate');
    assert.strictEqual(isCorporate('user@tiktok.com'), true, 'tiktok.com should be corporate');
    assert.strictEqual(isCorporate('user@linkedin.com'), true, 'linkedin.com should be corporate');
  });

  test('isCorporate-legitimate-domain-passes', async () => {
    assert.strictEqual(isCorporate('user@gmail.com'), false, 'gmail.com should not be corporate');
    assert.strictEqual(isCorporate('user@somiibo.com'), false, 'Custom domain should not be corporate');
    assert.strictEqual(isCorporate('user@mailinator.com'), false, 'Disposable is a separate category');
  });

  test('isCorporate-accepts-domain-only', async () => {
    assert.strictEqual(isCorporate('meta.com'), true, 'Should work with bare domain');
    assert.strictEqual(isCorporate('gmail.com'), false, 'Should work with bare domain');
  });

  test('isCorporate-handles-edge-cases', async () => {
    assert.strictEqual(isCorporate(''), false, 'Empty string should return false');
    assert.strictEqual(isCorporate(null), false, 'Null should return false');
    assert.strictEqual(isCorporate(undefined), false, 'Undefined should return false');
  });

  test('isCorporate-case-insensitive', async () => {
    assert.strictEqual(isCorporate('user@META.COM'), true, 'Should be case-insensitive');
    assert.strictEqual(isCorporate('USER@Instagram.Com'), true, 'Should be case-insensitive');
  });

  // --- isDisposable helper ---
  test('isDisposable-vendor-domain-detected', async () => {
    assert.strictEqual(isDisposable('user@mailinator.com'), true, 'mailinator.com should be disposable');
    assert.strictEqual(isDisposable('user@guerrillamail.com'), true, 'guerrillamail.com should be disposable');
  });

  test('isDisposable-custom-domain-detected', async () => {
    assert.strictEqual(isDisposable('user@sharebot.net'), true, 'Custom list domain should be disposable');
    assert.strictEqual(isDisposable('user@pickmemail.com'), true, 'Custom list domain should be disposable');
  });

  test('isDisposable-legitimate-domain-passes', async () => {
    assert.strictEqual(isDisposable('user@gmail.com'), false, 'gmail.com should not be disposable');
    assert.strictEqual(isDisposable('user@somiibo.com'), false, 'Custom domain should not be disposable');
  });

  test('isDisposable-accepts-domain-only', async () => {
    assert.strictEqual(isDisposable('mailinator.com'), true, 'Should work with bare domain');
    assert.strictEqual(isDisposable('gmail.com'), false, 'Should work with bare domain');
  });

  test('isDisposable-handles-edge-cases', async () => {
    assert.strictEqual(isDisposable(''), false, 'Empty string should return false');
    assert.strictEqual(isDisposable(null), false, 'Null should return false');
    assert.strictEqual(isDisposable(undefined), false, 'Undefined should return false');
  });

  // --- Selective checks ---
  test('checks-format-only', async () => {
    // "test@gmail.com" normally blocked by localPart, but only running format
    const result = await validate('test@gmail.com', { checks: ['format'] });

    assert.strictEqual(result.valid, true, 'Should pass with only format check');
    assert.strictEqual(result.checks.format.valid, true, 'Format should pass');
    assert.strictEqual(result.checks.localPart, undefined, 'localPart should not run');
    assert.strictEqual(result.checks.disposable, undefined, 'disposable should not run');
  });

  test('checks-format-and-disposable-skips-localpart', async () => {
    // "test@gmail.com" would be blocked by localPart, but we only run format + disposable
    const result = await validate('test@gmail.com', { checks: ['format', 'disposable'] });

    assert.strictEqual(result.valid, true, 'Should pass without localPart check');
    assert.strictEqual(result.checks.format.valid, true, 'Format should pass');
    assert.strictEqual(result.checks.disposable.blocked, false, 'Disposable should pass');
    assert.strictEqual(result.checks.localPart, undefined, 'localPart should not run');
  });

  test('checks-format-and-disposable-still-blocks-disposable', async () => {
    const result = await validate('rachel.greene@mailinator.com', { checks: ['format', 'disposable'] });

    assert.strictEqual(result.valid, false, 'Disposable should still fail');
    assert.strictEqual(result.checks.disposable.blocked, true, 'Should be blocked');
  });

  test('checks-default-matches-expected', async () => {
    assert.deepStrictEqual(DEFAULT_CHECKS, ['format', 'disposable', 'corporate', 'localPart', 'typo'], 'DEFAULT_CHECKS should be all free sync checks (no dns/mailbox)');
    assert.deepStrictEqual(ALL_CHECKS, ['format', 'disposable', 'corporate', 'localPart', 'typo', 'dns', 'mailbox'], 'ALL_CHECKS should add dns + mailbox');
  });

  // --- DNS check behavior ---
  test('dns-not-in-default-checks', async () => {
    const result = await validate('rachel.greene@gmail.com');

    assert.strictEqual(result.valid, true, 'Should be valid');
    assert.strictEqual(result.checks.dns, undefined, 'DNS should not run with default checks (async/slow: opt-in)');
  });

  test('dns-valid-domain-passes', async () => {
    // Offline-safe: on network errors the dns check is skipped (valid stays true);
    // only definitive no-MX/NXDOMAIN answers block.
    const result = await validate('rachel.greene@gmail.com', { checks: ['format', 'dns'] });

    assert.strictEqual(result.valid, true, 'gmail.com should pass the DNS check');
    assert.notStrictEqual(result.checks.dns, undefined, 'Should have dns check result');
  });

  test('dns-nonexistent-domain-fails', { skip: !process.env.TEST_EXTENDED_MODE
    ? 'TEST_EXTENDED_MODE not set (requires live DNS resolution)'
    : false }, async () => {
    const result = await validate('rachel.greene@thisdomaindoesnotexist99887766.com', { checks: ['format', 'dns'] });

    assert.strictEqual(result.valid, false, 'Nonexistent domain should fail the DNS check');
    assert.strictEqual(result.checks.dns.valid, false, 'DNS check should fail');
  });

  test('dns-server-failure-skips-the-check', async (t) => {
    await pointDnsAtServerAnswering(t, RCODE_SERVFAIL);
    const result = await validate('rachel.greene@gmail.com', { checks: ['format', 'dns'] });

    assert.strictEqual(result.valid, true, 'A DNS server failure (SERVFAIL) should not block the address');
    assert.deepStrictEqual(result.checks.dns, { valid: true, skipped: true, reason: 'DNS error: ESERVFAIL' }, 'SERVFAIL should skip the DNS check');
  });

  test('dns-nxdomain-answer-fails', async (t) => {
    await pointDnsAtServerAnswering(t, RCODE_NXDOMAIN);
    const result = await validate('rachel.greene@gmail.com', { checks: ['format', 'dns'] });

    assert.strictEqual(result.valid, false, 'An NXDOMAIN answer should fail the DNS check');
    assert.strictEqual(result.checks.dns.reason, 'DNS lookup failed: ENOTFOUND', 'NXDOMAIN should block with its reason');
    assert.strictEqual(result.checks.dns.valid, false, 'DNS check should fail');
  });

  // --- Mailbox verification behavior ---
  test('mailbox-not-in-default-checks', async () => {
    const result = await validate('rachel.greene@gmail.com');

    assert.strictEqual(result.valid, true, 'Should be valid');
    assert.strictEqual(result.checks.mailbox, undefined, 'Mailbox should not run with default checks');
  });

  test('mailbox-skipped-without-api-key', async () => {
    const env = ownEnv(['NEVERBOUNCE_API_KEY', 'ZEROBOUNCE_API_KEY']);
    const result = await validate('rachel.greene@gmail.com', { checks: ALL_CHECKS, env });

    assert.strictEqual(result.valid, true, 'Should still be valid');
    assert.notStrictEqual(result.checks.mailbox, undefined, 'Should have mailbox check');
    assert.strictEqual(result.checks.mailbox.skipped, true, 'Should be marked as skipped');
  });

  // Each service answers with the person it was asked about, and this answer has no verdict
  const ANSWERS_WITH_NO_VERDICT = {
    NEVERBOUNCE_API_KEY: { status: 'success', address_info: { original_email: 'quentin.featherstone@example.com' } },
    ZEROBOUNCE_API_KEY: { address: 'quentin.featherstone@example.com', firstname: 'Quentin', lastname: 'Featherstone' },
  };

  for (const [key, answer] of Object.entries(ANSWERS_WITH_NO_VERDICT)) {
    test(`mailbox-answer-with-no-verdict-passes-the-address-and-is-logged-by-its-fields-alone (${key})`, async (t) => {
      const env = ownEnv({ NEVERBOUNCE_API_KEY: undefined, ZEROBOUNCE_API_KEY: undefined, [key]: 'made-up-key' });
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      // The service is a cloud that costs money
      t.mock.method(globalThis, 'fetch', async () => Response.json(answer));

      const { valid } = await validate('quentin.featherstone@example.com', { checks: ['mailbox'], env });

      const said = lines.join('\n');
      assert.strictEqual(valid, true);
      assert.ok(said.includes(Object.keys(answer).join(', ')), `a line names the fields: ${said}`);
      assert.doesNotMatch(said, /quentin|featherstone/i);
    });
  }

  // Each service's way to refuse a check, its words quoting the address
  const REFUSALS = {
    NEVERBOUNCE_API_KEY: { status: 'general_failure', message: 'quentin.featherstone@example.com cannot be checked' },
    ZEROBOUNCE_API_KEY: { error: 'quentin.featherstone@example.com cannot be checked' },
  };

  for (const [key, answer] of Object.entries(REFUSALS)) {
    test(`mailbox-check-that-is-refused-has-one-line-of-the-request-and-its-person-and-without-the-address (${key})`, async (t) => {
      const env = ownEnv({ NEVERBOUNCE_API_KEY: undefined, ZEROBOUNCE_API_KEY: undefined, [key]: 'made-up-key' });
      const { ctx } = ownContext(ownOmega(), {}, { user: { auth: { uid: 'reader-1' } } });
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      t.mock.method(globalThis, 'fetch', async () => Response.json(answer));

      const { valid } = await validate('quentin.featherstone@example.com', { checks: ['mailbox'], env, ctx });

      assert.strictEqual(valid, true, 'a check that fails lets the address pass');
      assert.deepStrictEqual(frontsOf(lines), [{ id: ctx.id, uid: 'reader-1' }]);
      assertNoneHolds(lines, ['quentin', 'featherstone']);
    });
  }

  // --- Mailbox verification API checks (require TEST_EXTENDED_MODE + mailbox API key) ---
  test('mailbox-valid-email-passes', { skip: !process.env.TEST_EXTENDED_MODE || !HAS_MAILBOX_API_KEY
    ? 'TEST_EXTENDED_MODE or mailbox API key not set'
    : false }, async (t) => {
    const result = await validate('disposable@gmail.com', { checks: ALL_CHECKS });

    // Provider errors fail open as { valid: true, error } with NO status field:
    // out of credits, bad key, timeouts. Nothing assertable; skip.
    if (result.checks.mailbox?.error) {
      return t.skip(`Mailbox verification unavailable: ${result.checks.mailbox.error}`);
    }

    assert.notStrictEqual(result.checks.mailbox, undefined, 'Should have mailbox check');
    assert.notStrictEqual(result.checks.mailbox.status, undefined, 'Should have status');
  });

  test('mailbox-not-called-when-dns-fails', { skip: !process.env.TEST_EXTENDED_MODE || !HAS_MAILBOX_API_KEY
    ? 'TEST_EXTENDED_MODE or mailbox API key not set'
    : false }, async (t) => {
    const result = await validate('rachel.greene@thisfakedomain99999.com', { checks: ALL_CHECKS });

    // Transient resolver errors fail open (dns: { valid: true, skipped: true })
    // and let mailbox run: the short-circuit can't be observed that run.
    if (result.checks.dns?.skipped) {
      return t.skip(`DNS lookup errored (${result.checks.dns.reason}): cannot observe short-circuit`);
    }

    assert.strictEqual(result.valid, false, 'Fake domain should be invalid');
    assert.strictEqual(result.checks.dns.valid, false, 'DNS check should fail (NXDOMAIN)');
    assert.strictEqual(result.checks.mailbox, undefined, 'Mailbox must NOT run after dns fails: the short-circuit saves a paid API call');
  });

  test('mailbox-nonexistent-mailbox-not-valid', { skip: !process.env.TEST_EXTENDED_MODE || !HAS_MAILBOX_API_KEY
    ? 'TEST_EXTENDED_MODE or mailbox API key not set'
    : false }, async (t) => {
    // Real-MX domain (gmail passes dns) with a fabricated local part: this is
    // the case that actually reaches the paid mailbox provider.
    const result = await validate('rachel.greene.zk84qx@gmail.com', { checks: ALL_CHECKS });

    assert.notStrictEqual(result.checks.mailbox, undefined, 'Should have mailbox check');

    const mb = result.checks.mailbox;

    // Provider errors fail open as { valid: true, error } with NO status; skip.
    if (mb.error) {
      return t.skip(`Mailbox verification unavailable: ${mb.error}`);
    }

    assert.ok('status' in mb, 'Should have status');
    assert.notStrictEqual(mb.status, 'valid', 'Fabricated gmail mailbox should not verify as valid');
  });
});
