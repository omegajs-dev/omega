/**
 * A whole old brand (test/lib/old-records.js) converted on real Firestore and Auth
 * emulators: every account is read back through `User` and compared with what the old
 * backend says of it. The suite fails without the firebase CLI or a JVM.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, captureConsole, needs } = require('@omega.js/devkit/test');
const { User } = require('@omega.js/account');

const { OPERATIONS } = require('../../../src/config.js');
const { startProjects } = require('../../lib/emulator-projects.js');
const { brandConfig, runService, projectWith, linesByRecord } = require('../../lib/migrations-fixtures.js');
const { OLD_BRAND, OLD_ACCOUNTS, OLD_RECORDS, OLD_NAMES } = require('../../lib/old-records.js');

const PEOPLE = Object.keys(OLD_ACCOUNTS);
const RECORDS = { ...Object.fromEntries(PEOPLE.map((uid) => [`users/${uid}`, OLD_ACCOUNTS[uid].record])), ...OLD_RECORDS };

/** What omega says of a stored account, in the words of the `was` beside each old one. */
function factsOf(record) {
  const user = new User(record);

  return {
    plan: user.plan,
    provider: user.subscription.payment.provider,
    everPaid: user.everPaid,
    suspended: user.subscription.status === 'suspended',
    trialed: user.subscription.trial.claimed,
    limits: user.usage.overrides,
    key: user.api.privateKey,
    // A service that holds nothing is no connected one
    connections: Object.fromEntries(Object.entries(user.connections)
      .filter(([, linked]) => Object.keys(linked).length > 0)
      .map(([service, linked]) => [service, Object.fromEntries(Object.entries(linked).map(([id, one]) => [id, one.token?.refresh_token]))])),
    referrals: user.affiliate.referrals.map(({ uid }) => uid),
    referredBy: user.attribution.affiliate.code,
  };
}

/** Whether a record holds a value at a path of names, `*` being any name. */
function holds(value, [name, ...rest]) {
  if (name === undefined) return value !== undefined;
  if (value === null || typeof value !== 'object') return false;

  return (name === '*' ? Object.values(value) : [value[name]]).some((inner) => holds(inner, rest));
}

/** The fields a run says it changes, one text for each fix, by the record's id. */
const namedFields = (lines) => Object.fromEntries(Object.entries(linesByRecord(lines))
  .map(([id, told]) => [id, told.flatMap((line) => line.match(/\b(?:Fixed|Would fix) \((.+)\)/)?.[1] ?? [])]));

describe('migrations-old-brand', { skip: needs('firebase', 'java') }, () => {
  let google;
  before(async () => { google = await startProjects('old-brand'); });
  after(() => google?.stop());

  const oldBrand = () => projectWith(google, RECORDS, PEOPLE);
  const run = (project, options) => runService(brandConfig(OLD_BRAND), { project, options });
  const convert = (project) => run(project, { migration: true, execute: true });
  const readAll = async (project) => Object.fromEntries(await Promise.all(Object.keys(RECORDS).map(async (path) => [path, await project.read(path)])));

  test('given every old record, one run leaves each account as the old backend says it is, and names nobody', async () => {
    const project = await oldBrand();

    const result = await convert(project);

    const left = await readAll(project);
    assert.deepStrictEqual(
      Object.fromEntries(PEOPLE.map((uid) => [uid, factsOf(left[`users/${uid}`])])),
      Object.fromEntries(PEOPLE.map((uid) => [uid, OLD_ACCOUNTS[uid].was])),
    );
    assert.strictEqual(result.status, 'success', result.reason);
  });

  test('given every old record, no old name is left in any of them after one run', async () => {
    const project = await oldBrand();

    await convert(project);

    const left = Object.entries(await readAll(project)).flatMap(([path, record]) => OLD_NAMES[path.split('/')[0]]
      .filter((name) => holds(record, name.split('.')))
      .map((name) => `${path}: ${name}`));
    assert.deepStrictEqual(left, []);
  });

  test('given a brand that is converted, a second run writes nothing', async () => {
    const project = await oldBrand();
    await convert(project);
    const written = project.writes().length;

    await convert(project);

    assert.ok(written > 0);
    assert.deepStrictEqual(project.writes().slice(written), []);
  });

  test('given the migrations run one by one in the opposite order, the records end the same', async () => {
    const [whole, backwards] = [await oldBrand(), await oldBrand()];

    await convert(whole);
    for (const { name } of [...OPERATIONS.migrations].reverse()) await run(backwards, { migration: name, execute: true });

    assert.deepStrictEqual(await readAll(backwards), await readAll(whole));
  });

  test('given the same records, a run without --execute names the same fields of each as the run with it', async (t) => {
    const project = await oldBrand();
    const lines = captureConsole(t);

    await run(project, { migration: true });
    const audited = namedFields(lines.splice(0));
    await convert(project);

    assert.ok(audited['paid-yearly'], 'the audit names what it would change');
    assert.deepStrictEqual(audited, namedFields(lines));
  });
});
