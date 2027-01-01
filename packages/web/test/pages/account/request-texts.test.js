/**
 * What the privacy page and the account page promise a person who asks for a copy of their data, or
 * for the deletion of their account: the longest time the law allows, and no number of days but the
 * 30 of a finished copy. Each says that the deletion ends an open data request. The privacy page
 * names the right to complain.
 *
 * The pages as the real engine renders them, their words read as a person reads them.
 */
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, before } = require('@omega.js/web/test');
const { buildWith, miniData } = require('../../lib/build.js');

// A number of hours, days or more, in digits or in words: each of them is a promise
const TIMES = /\b(?:\d+|an?|one|two|three|four|five|six|seven|ten|fourteen|thirty)[- ](?:business |calendar |working )?(?:hour|day|week|month)s?\b/gi;
// But for how long a finished copy can be fetched, and how soon after it a new one can be asked for
const OF_A_COPY = /^30[- ]days?$/;

const wordsOf = ($part) => $part.text().replace(/\s+/g, ' ').trim();

/** What stands below a heading of the privacy page, up to the next one of its kind. */
function below($, title) {
  const $heading = $('h2').filter((at, heading) => wordsOf($(heading)) === title);
  assert.strictEqual($heading.length, 1, `the privacy page has one part "${title}"`);

  return wordsOf($heading.nextUntil('h2'));
}

describe('account-request-texts', () => {
  let $privacy;
  // The four parts that are about a request, each as its words
  let parts;

  before(async () => {
    const pages = await buildWith(miniData, {}, 'request-texts');
    const $account = cheerio.load(pages.get('/dashboard/account'));
    $privacy = cheerio.load(pages.get('/privacy'));
    parts = {
      'the privacy page, of a deletion': below($privacy, 'Request Your Data to Be Removed or Deleted'),
      'the privacy page, of a copy': below($privacy, 'Request a Copy of Your Data'),
      'the account page, of a deletion': wordsOf($account('#delete-section')),
      'the account page, of a copy': wordsOf($account('#data-request-section')),
    };
  });

  /** The parts whose words fail a check, by name. */
  const partsWithout = (isSaid) => Object.keys(parts).filter((part) => !isSaid(parts[part]));

  test('each part says how long its request can take, and names no number of days but the 30 of a finished copy', () => {
    const promised = (part) => (parts[part].match(TIMES) || []).filter((time) => !(part.endsWith('of a copy') && OF_A_COPY.test(time)));

    assert.deepStrictEqual(partsWithout((words) => words.includes('This can take up to the longest time the law allows')), []);
    assert.deepStrictEqual(Object.keys(parts).flatMap((part) => promised(part).map((time) => `${part}: ${time}`)), []);
  });

  test('each part says that asking for the deletion cancels an open data request at once', () => {
    const inOneSentence = ['delet', 'data request', 'cancel', 'open', 'at once'];

    assert.deepStrictEqual(partsWithout((words) => words.split(/(?<=\.)\s+/).some((sentence) => inOneSentence.every((word) => sentence.includes(word)))), []);
  });

  test('the privacy page says among what a person can do that they can lodge a complaint with their data protection authority', () => {
    const $right = $privacy('li').filter((at, item) => wordsOf($privacy(item)).includes('lodge a complaint with your local data protection authority'));

    assert.strictEqual($right.length, 1);
    assert.ok(wordsOf($right.parent()).includes('You may request to have your account deleted'), 'it stands beside the other choices');
  });
});
