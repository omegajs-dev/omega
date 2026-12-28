/**
 * The feedback page and the person on it: the form takes no press before the page knows who that
 * is, and somebody who signs in over them finds nothing of theirs.
 *
 * The real page module runs over the built page, its people signed in through the real client and
 * the real SDK. The backend's answer is the case's.
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const { describe, test, before, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { brandPage } = require('../../lib/brand-page.js');
const { buildWith, miniData } = require('../../lib/build.js');
const { builtBody } = require('../../lib/built-body.js');
const { googleAuth, claimsOf, CLOUD } = require('../../lib/google-auth.js');
const { keptSession } = require('../../lib/kept-session.js');
const { CORE_DIR, THEMES_DIR } = require('../../lib/web-target.js');

const wait = { timeout: SPAWN_TIMEOUT };

const FEEDBACK = 'POST /omega/user/feedback';
const BOB = 'bob@brand.test';

const CONFIG = { ...PAGE_CONFIG, environment: 'production', cloud: CLOUD };

// Built once, for every case's page.
let body;

/** The page with its modules loaded, and nothing of it started. `query` stands behind its address. */
function feedbackPage(routes = {}, query = '') {
  return brandPage({
    url: `https://brand.test/feedback${query}`,
    html: body,
    routes: {
      ...googleAuth(),
      '/omega/health': { json: {} },
      // The backend asks for a review of whoever likes the brand
      [FEEDBACK]: { json: { review: { promptReview: true, reviewURL: 'https://reviews.test/brand' } } },
      // The picture of an account that has none of its own
      'https://ui-avatars.com/api/': { abort: true },
      ...routes,
    },
    modules: {
      theme: path.join(THEMES_DIR, 'bootstrap', '_theme.js'),
      feedback: path.join(CORE_DIR, 'js', 'pages', 'feedback', 'index.js'),
      visit: path.join(__dirname, '..', '..', 'lib', 'page', 'auth.js'),
    },
  });
}

const form = ({ call }) => call(() => {
  const $form = document.getElementById('feedback-form');
  return { state: $form.dataset.formState, isHeld: $form.querySelector('button[type="submit"]').disabled };
});

const READY = { state: 'ready', isHeld: false };

/** Rate the brand, say what is good about it and send it. */
const send = ({ call }, rating, words) => call((loaded, id, text) => {
  document.querySelector(`.feedback-rating-btn[data-rating="${id}"]`).click();
  document.getElementById('feedback-positive').value = text;
  document.querySelector('#feedback-form button[type="submit"]').click();
}, rating, words);

describe('feedback', () => {
  before(async () => {
    const $ = cheerio.load(builtBody((await buildWith(miniData, {}, 'feedback')).get('/feedback')));
    $('img').remove();
    body = $('body').html();
  });

  test('somebody who signs in over a person who has rated, typed and sent finds no mark and no dialog, and can send their own', async (t) => {
    const opened = await feedbackPage();
    const { call, page, requests } = opened;
    await call(async ({ visit, feedback }, config) => {
      // Bootstrap takes nothing back from a dialog that still comes up
      document.addEventListener('shown.bs.modal', ({ target }) => { target.dataset.case = 'stands'; });
      await visit.boot(config, { account: {} });
      await feedback.default();
    }, CONFIG);
    await t.waitFor(async () => assert.deepStrictEqual(await form(opened), READY), wait);
    await send(opened, 'love', 'Words of Ada');
    await page.waitForSelector('#review-modal[data-case="stands"]', wait);
    assert.strictEqual((await form(opened)).state, 'submitted');

    await call(({ visit }, email) => visit.signIn(email), BOB);

    assert.deepStrictEqual(await call(() => ({
      marked: document.querySelectorAll('.feedback-rating-btn.active').length,
      rating: document.getElementById('feedback-rating-input').value,
      words: document.getElementById('feedback-positive').value,
      dialogs: document.querySelectorAll('.modal.show').length,
    })), { marked: 0, rating: '', words: '', dialogs: 0 });
    assert.deepStrictEqual(await form(opened), READY);
    await send(opened, 'like', 'Words of Bob');
    await t.waitFor(() => assert.strictEqual(requests(FEEDBACK).length, 2), wait);
    const { headers, body: sent } = requests(FEEDBACK).at(-1);
    assert.deepStrictEqual([claimsOf(headers.authorization).email, sent.rating, sent.positive], [BOB, 'like', 'Words of Bob']);
  });

  test('a rating in the address marks its button, and one that no button has, a broken one too, is none', async () => {
    const rated = async (query) => {
      const { call } = await feedbackPage({}, query);
      return call(async ({ visit, feedback }, config) => {
        await visit.boot(config);
        await feedback.default();
        return {
          marked: [...document.querySelectorAll('.feedback-rating-btn.active')].map(($btn) => $btn.dataset.rating),
          rating: document.getElementById('feedback-rating-input').value,
        };
      }, CONFIG);
    };

    assert.deepStrictEqual(await rated('?rating=love'), { marked: ['love'], rating: 'love' });

    for (const query of ['?rating=%22', '?rating=anything']) {
      assert.deepStrictEqual(await rated(query), { marked: [], rating: '' }, query);
    }
  });

  test('the form cannot be sent before the page knows who is signed in', async (t) => {
    const kept = keptSession({ uid: 'u1', email: 'a@brand.test' });
    t.after(kept.settle);
    const opened = await feedbackPage(kept.routes);
    await kept.keep(opened.call);
    await opened.call(async ({ visit, feedback }, config) => {
      await visit.boot(config);
      await feedback.default();
    }, CONFIG);

    await send(opened, 'love', 'Too early');
    assert.strictEqual((await form(opened)).state, 'initializing');
    assert.deepStrictEqual(opened.requests(FEEDBACK), []);

    kept.settle();
    await t.waitFor(async () => assert.deepStrictEqual(await form(opened), READY), wait);
  });
});
