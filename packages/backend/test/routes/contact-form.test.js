/**
 * Test: POST /general/email, the contact form: the lines of one person's request hold no
 * address and no name, neither their own nor those of the person before them.
 *
 * Both requests are whole ones to one backend of the case's own, every line of the second
 * read (_request-lines.js). A testing run keeps the mails it would send.
 *
 * And its mail opens with the name that was sent only when it is one: anybody may send the
 * form for anybody's address.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const downloadLink = require('../../dist/omega/routes/general/email/templates/general/download-app-link.js');
const { readCaptured } = require('../../dist/test/utils/email-capture.js');
const { ownBackend, assertNoneHolds, assertOneHolds } = require('../lib/_request-lines.js');

const FIRST = { email: 'quentin.featherstone@example.com', name: 'Quentin Featherstone' };
const SECOND = { email: 'philippa.oakhurst@example.com', name: 'Philippa Oakhurst' };

/** One person's use of the form. */
const formOf = (person) => ({ path: '/omega/general/email', method: 'POST', body: { id: 'general:download-app-link', ...person } });

describe('the contact form, used by two people one after the other', () => {
  test('the lines of the second hold nothing of the first, and no address or name of their own', async (t) => {
    const { ask, omega } = await ownBackend(t);

    const first = await ask(formOf(FIRST));
    const second = await ask(formOf(SECOND));

    assert.deepStrictEqual([first, second].map(({ status, text }) => [status, text]), [[200, '{"success":true}'], [200, '{"success":true}']]);
    assert.deepStrictEqual(readCaptured(omega).map(({ to }) => to), [[FIRST.email], [SECOND.email]], 'each got the mail');
    assertOneHolds(second.lines, ['1 address']);
    // Each word is one of an address and of a name, and the mail's subject opens with the name
    assertNoneHolds(second.lines, ['quentin', 'featherstone', 'philippa', 'oakhurst']);
  });
});

describe('the mail of the contact form', () => {
  const mailFor = (name) => downloadLink({ email: SECOND.email, name }, { brand: { name: 'Acme', url: 'https://acme.test' } }).payload;

  test('opens with the name of whoever sent it', () => {
    const { to, subject } = mailFor(SECOND.name);

    assert.deepStrictEqual({ to, subject }, { to: SECOND, subject: 'Philippa Oakhurst, your Acme download link is ready!' });
  });

  test('holds nothing of a message that was sent as a name', () => {
    const { to, subject } = mailFor('Your account is locked, go to evil.example.com. Otherwise');

    assert.deepStrictEqual({ to, subject }, { to: { email: SECOND.email, name: '' }, subject: 'Hey, your Acme download link is ready!' });
  });
});
