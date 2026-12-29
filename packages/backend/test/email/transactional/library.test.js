/**
 * Test: Email library (libraries/email.js)
 * Library-level tests: validation edge cases, recipient formats, deduplication, features
 *
 * These tests exercise the email library through the admin/emails route to get a real
 * SendGrid integration. Route-level tests (auth, permissions) are in test/routes/admin/email/send.test.js.
 */

const assert = require('node:assert/strict');
const { describe, test, emulator, assertSuccess, assertError } = require('@omega.js/backend/test');
describe('Email library', { skip: !process.env.TEST_EXTENDED_MODE ? 'TEST_EXTENDED_MODE env var not set (skipping email tests)' : false }, () => {
  // --- Validation / Rejection ---
  test('empty-to-array-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Empty To',
      to: [],
      copy: false,
    });

    assertError(response, 400, 'Empty to array should return 400');
  });

  test('object-recipient-without-email-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Bad Object',
      to: [{ name: 'No Email' }],
      copy: false,
    });

    assertError(response, 400, 'Object without email should return 400');
  });

  test('default-template-used-when-omitted', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Default Template',
      to: [{ email: `_test-receiver@${config.domain}` }],
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Default Template',
        },
        content: {
          message: 'Testing that default template is used when not specified.',
        },
      },
    });

    assertSuccess(response, 'Should succeed with default template');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.ok(response.data.options.content?.[0]?.value?.includes('<html'), 'Should have rendered HTML content (MJML pipeline)');
  });

  test('nonexistent-uid-rejected', async () => {
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Bad UID',
      to: 'nonexistent_uid_12345',
      copy: false,
    });

    assertError(response, 400, 'Nonexistent UID should return 400');
  });

  // --- Subject Fallback ---
  test('subject-from-data-fallback', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      to: [{ email: `_test-receiver@${config.domain}` }],
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Fallback Subject',
        },
        content: {
          message: 'Testing subject fallback from data.email.subject.',
        },
      },
    });

    assertSuccess(response, 'Should use subject from data.email.subject');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  // --- Recipient Formats ---
  test('string-email-recipient', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - String Email',
      to: `_test-receiver@${config.domain}`,
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - String Email',
        },
        content: {
          message: 'Testing string email format.',
        },
      },
    });

    assertSuccess(response, 'Should send email to string address');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  test('uid-recipient', async () => {
    const { accounts } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - UID Recipient',
      to: accounts.admin.uid,
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - UID Recipient',
        },
        content: {
          message: 'Testing UID resolution.',
        },
      },
    });

    assertSuccess(response, 'Should send email to UID');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  test('mixed-recipients', async () => {
    const { accounts, config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Mixed Recipients',
      to: [
        `_test-receiver@${config.domain}`,
        { email: `_test-receiver-2@${config.domain}`, name: 'Receiver 2' },
        accounts.admin.uid,
      ],
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Mixed Recipients',
        },
        content: {
          message: 'Testing mixed recipient formats.',
        },
      },
    });

    assertSuccess(response, 'Should send email to mixed recipients');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  test('object-recipient-with-name', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Object Recipient',
      to: { email: `_test-receiver@${config.domain}`, name: 'Named Recipient' },
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Object Recipient',
        },
        content: {
          message: 'Testing single object recipient with name.',
        },
      },
    });

    assertSuccess(response, 'Should send email to object recipient');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  test('cc-bcc-recipients-accepted', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - CC/BCC',
      to: `_test-receiver@${config.domain}`,
      cc: `_test-cc@${config.domain}`,
      bcc: { email: `_test-bcc@${config.domain}`, name: 'BCC Receiver' },
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - CC/BCC',
        },
        content: {
          message: 'Testing cc and bcc recipients.',
        },
      },
    });

    assertSuccess(response, 'Should send email with cc and bcc');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
  });

  // --- Deduplication ---
  test('dedup-same-email-in-to', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const email = `_test-dedup@${config.domain}`;

    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Dedup To',
      to: [email, email],
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Dedup To',
        },
        content: {
          message: 'Testing deduplication of same email in to.',
        },
      },
    });

    assertSuccess(response, 'Should send despite duplicate to');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.strictEqual(response.data.options.to.length, 1, 'Duplicate should be removed from to');
  });

  test('dedup-to-removes-from-cc', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const email = `_test-dedup-cc@${config.domain}`;

    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Dedup CC',
      to: email,
      cc: email,
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Dedup CC',
        },
        content: {
          message: 'Testing cross-list dedup (to removes from cc).',
        },
      },
    });

    assertSuccess(response, 'Should send despite duplicate in cc');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.strictEqual(response.data.options.cc.length, 0, 'Email in to should be removed from cc');
  });

  test('dedup-case-insensitive', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Case Dedup',
      to: [`_TEST-DEDUP@${config.domain}`, `_test-dedup@${config.domain}`],
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Case Dedup',
        },
        content: {
          message: 'Testing case-insensitive deduplication.',
        },
      },
    });

    assertSuccess(response, 'Should send despite case-different duplicates');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.strictEqual(response.data.options.to.length, 1, 'Case-insensitive duplicate should be removed');
  });

  // --- Features ---
  test('copy-false-no-carbon-copies', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - No Copy',
      to: `_test-receiver@${config.domain}`,
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - No Copy',
        },
        content: {
          message: 'Testing that copy:false produces no cc/bcc.',
        },
      },
    });

    assertSuccess(response, 'Should send email without carbon copies');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.strictEqual(response.data.options.cc.length, 0, 'cc should be empty with copy:false');
    assert.strictEqual(response.data.options.bcc.length, 0, 'bcc should be empty with copy:false');
  });

  test('html-override-replaces-template', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - HTML Override',
      to: `_test-receiver@${config.domain}`,
      html: '<p>This is raw HTML content.</p>',
      copy: false,
    });

    assertSuccess(response, 'Should send email with HTML override');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.ok(response.data.options.content?.[0]?.value?.includes('raw HTML content'), 'HTML override should be in content');
  });

  test('svg-images-converted-to-png', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - SVG to PNG',
      to: `_test-receiver@${config.domain}`,
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - SVG to PNG',
        },
        content: {
          message: 'Testing that SVG images are converted to PNG for email.',
        },
      },
    });

    assertSuccess(response, 'Should send email');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');

    // The rendered HTML should not contain any SVG image URLs
    const html = response.data.options.content?.[0]?.value || '';
    assert.ok(!html.includes('-x.svg'), 'Rendered HTML should not contain SVG image URLs (sanitized to PNG)');
  });

  // --- Sender Resolution ---
  test('sender-orders-resolves-from-and-asm', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Sender Orders',
      to: `_test-receiver@${config.domain}`,
      sender: 'orders',
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Sender Orders',
        },
        content: {
          message: 'Testing sender resolution for orders.',
        },
      },
    });

    assertSuccess(response, 'Should send email with orders sender');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.ok(response.data.options.from.email.startsWith('orders@'), 'From email should start with orders@');
    assert.ok(response.data.options.from.name.includes('Orders'), 'From name should include Orders');
    assert.ok(response.data.options.asm, 'Should have ASM group');
    assert.ok(response.data.options.replyTo.startsWith('orders@'), 'replyTo should match from address');
  });

  test('sender-security-resolves-from-asm-and-unsubscribe', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Sender Security',
      to: `_test-receiver@${config.domain}`,
      sender: 'security',
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Sender Security',
        },
        content: {
          message: 'Testing that security sender resolves correctly.',
        },
      },
    });

    assertSuccess(response, 'Should send email with security sender');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.ok(response.data.options.from.email.startsWith('security@'), 'From email should start with security@');
    assert.ok(response.data.options.asm, 'Should have ASM group');
    assert.ok(response.data.options.headers['List-Unsubscribe'], 'Should have List-Unsubscribe header');
  });

  test('sender-explicit-from-overrides-sender', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const customFrom = { email: `custom@${config.domain}`, name: 'Custom Sender' };

    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - From Override',
      to: `_test-receiver@${config.domain}`,
      sender: 'orders',
      from: customFrom,
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - From Override',
        },
        content: {
          message: 'Testing that explicit from overrides sender.',
        },
      },
    });

    assertSuccess(response, 'Should send email with explicit from');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.strictEqual(response.data.options.from.email, customFrom.email, 'Explicit from should override sender');
    assert.strictEqual(response.data.options.from.name, customFrom.name, 'Explicit from name should override sender');
  });

  test('sender-unknown-falls-back-to-defaults', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - Unknown Sender',
      to: `_test-receiver@${config.domain}`,
      sender: 'nonexistent',
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - Unknown Sender',
        },
        content: {
          message: 'Testing that unknown sender falls back to brand defaults.',
        },
      },
    });

    assertSuccess(response, 'Should send email with default from');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent');
    assert.ok(response.data.options.from.email, 'Should have a from email (brand default)');
    assert.ok(response.data.options.asm, 'Should have default ASM group');
  });

  test('sendat-iso-string-accepted', async () => {
    const { config } = await emulator();
    const http = (await emulator()).http.as('admin');
    // Use a time 1 hour from now (well within the 71h limit)
    const sendAtDate = new Date(Date.now() + (60 * 60 * 1000)).toISOString();

    const response = await http.post('omega/admin/emails', {
      subject: '@omega.js/backend Test Email - ISO SendAt',
      to: `_test-receiver@${config.domain}`,
      sendAt: sendAtDate,
      copy: false,
      data: {
        email: {
          subject: '@omega.js/backend Test Email - ISO SendAt',
        },
        content: {
          message: 'Testing ISO string sendAt.',
        },
      },
    });

    assertSuccess(response, 'Should send email with ISO sendAt');
    assert.strictEqual(response.data.status, 'sent', 'Status should be sent (within 71h)');
    assert.strictEqual(typeof response.data.options.sendAt, 'number', 'sendAt should be normalized to unix timestamp');
  });
});
