/**
 * Test: a whole sign-up names its person by id: no normal line of the account's making, of
 * the browser's request or of the slow work after them holds the address, the name and the
 * company guessed from it, or the address of the one who referred them.
 *
 * The real steps over a project of the case's own on the emulators (_signup-lane.js), every
 * line of the process read. The one stand-in is the AI model's server, a cloud.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { modelServer } = require('../../lib/_model-server.js');
const { signupLane, person, TICKS } = require('../../lib/_signup-lane.js');
const { recordLines, assertNoneHolds } = require('../../lib/_request-lines.js');

const UID = 'newcomer-1';
const EMAIL = 'quentin.featherstone@example.com';
const NEWCOMER = { ...person(UID), email: EMAIL, providerData: [{ providerId: 'google.com', uid: 'google-newcomer-1', email: EMAIL }] };

const REFERRER = { auth: { uid: 'referrer-1', email: 'philippa.oakhurst@example.com' }, affiliate: { code: 'REF7', referrals: [] } };

// Every box ticked and a referral, so each part of the slow work has something to do
const SIGNUP = {
  consent: { ...TICKS, marketing: { ...TICKS.marketing, granted: true } },
  attribution: { affiliate: { code: 'REF7' } },
};

// What the model makes of the address
const GUESS = JSON.stringify({ firstName: 'quentin', lastName: 'featherstone', company: 'cogsworth', confidence: 0.9 });

describe('the lines of a sign-up', () => {
  test('hold the id, and no address, guessed name or company', async (t) => {
    const lane = await signupLane(t, { people: [NEWCOMER], docs: { 'users/referrer-1': REFERRER } });
    const written = recordLines(t);

    await lane.created(UID);
    await lane.browser(UID, SIGNUP);
    modelServer(t, [GUESS]);
    await lane.work(UID);

    const { personal } = await lane.record(UID);
    assert.deepStrictEqual([personal.name.first, personal.name.last, personal.company.name], ['Quentin', 'Featherstone', 'Cogsworth'], 'the name was guessed');
    assert.strictEqual((await lane.job(UID)).status, 'completed', 'and every part ran');
    assert.ok((await lane.mails(UID)).includes(lane.welcome), 'the mails among them');

    const { lines } = written();
    assert.ok(lines.some((line) => line.includes(UID)), 'a line holds the id');
    assertNoneHolds(lines, ['quentin', 'featherstone', 'cogsworth', 'philippa', 'oakhurst']);
  });

  test('whose slow work is refused with the address in the refusal: the job says what failed, and neither it nor a line holds the address', async (t) => {
    const hook = `export default async () => { throw new Error('The list refused <${EMAIL}>'); };\n`;
    const lane = await signupLane(t, { people: [NEWCOMER], files: { 'hooks/auth/on-signup.js': hook } });
    const written = recordLines(t);

    await lane.created(UID);
    await lane.browser(UID, { consent: TICKS });
    modelServer(t, [GUESS]);
    await lane.work(UID);

    const { status, error } = await lane.job(UID);
    assert.deepStrictEqual([status, error], ['failed', 'hook: The list refused <***>']);
    assertNoneHolds(written().lines, ['quentin', 'featherstone']);
  });
});
