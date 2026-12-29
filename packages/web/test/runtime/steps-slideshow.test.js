/**
 * The step slideshow (`core/js/libs/steps-slideshow.js`), as the download window runs it: started at
 * each opening on the same markup, and stopped at each close.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, casePage } = require('@omega.js/web/test');
const { CORE_DIR } = require('../lib/web-target.js');

const SLIDESHOW = `<div class="steps-slideshow">
  <div class="step-slide">one</div><div class="step-slide">two</div><div class="step-slide">three</div><div class="step-slide">four</div>
  <button type="button" class="step-prev">Back</button><div class="steps-dots"></div>
  <button type="button" class="step-next"><span class="button-text">Next</span></button>
</div>`;

describe('steps-slideshow', () => {
  test('one press goes one step, however often the window was opened', async () => {
    const { load, call } = await casePage({ html: SLIDESHOW });
    await load({ steps: path.join(CORE_DIR, 'js', 'libs', 'steps-slideshow.js') });

    const visits = await call(({ steps }) => [1, 2, 3].map(() => {
      const shown = () => document.querySelector('.step-slide.active').textContent;
      const press = (button) => { document.querySelector(`.step-${button}`).click(); return shown(); };

      steps.startSlideshow(document.querySelector('.steps-slideshow'));
      const visit = [shown(), press('next'), press('next'), press('prev')];
      steps.stopSlideshow();
      return visit;
    }));

    assert.deepStrictEqual(visits, Array(3).fill(['one', 'two', 'three', 'two']));
  });
});
