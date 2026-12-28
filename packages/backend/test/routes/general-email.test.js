/**
 * Test: POST /general/email counts its callers by network: two addresses of one network are
 * one caller to its filter, which sends the first two mails of a caller and no more. The
 * lines of a request are contact-form.test.js's.
 *
 * Whole requests to one backend of the case's own; a testing run keeps the mails it would send.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { readCaptured } = require('../../dist/test/utils/email-capture.js');
const { ownBackend } = require('../lib/_request-lines.js');

describe('the filter of the contact form', () => {
  test('addresses-of-one-network-are-one-caller', async (t) => {
    const { ask, omega } = await ownBackend(t);
    // Each for another person, since the filter counts whom a mail goes to as well
    const askFrom = (address, to) => ask({
      path: '/omega/general/email',
      method: 'POST',
      headers: { 'x-forwarded-for': address },
      body: { id: 'general:download-app-link', email: to },
    });

    const answers = [
      await askFrom('2001:db8:1:2::1', 'first@example.com'),
      await askFrom('2001:db8:1:2::2', 'second@example.com'),
      await askFrom('2001:db8:1:2:aaaa:bbbb:cccc:dddd', 'third@example.com'),
      await askFrom('2001:db8:1:3::1', 'fourth@example.com'),
    ];

    assert.deepStrictEqual(answers.map(({ status, text }) => [status, text]), Array(4).fill([200, '{"success":true}']));
    assert.deepStrictEqual(readCaptured(omega).map(({ to }) => to), [['first@example.com'], ['second@example.com'], ['fourth@example.com']]);
  });
});
