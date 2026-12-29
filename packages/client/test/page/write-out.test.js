/**
 * `createWriter(show)`: how a page writes out an answer that comes in a part every 3 seconds, so
 * that it seems to come without a stop. It moves through the stored JSON text, so a text and an
 * object with many texts go the same way, in the order the AI wrote them.
 *
 * Each case is a real page whose frames and clock the case moves by hand, and looks at every
 * value the writer showed. What the end of a job does to it is jobs.test.js's.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, clientPage, SRC, SPAWN_TIMEOUT } = require('../lib/door.js');

const modules = {
  write: path.join(SRC, 'modules', 'write-out.js'),
  page: path.join(__dirname, '..', 'lib', 'page', 'write-out.js'),
};
const REDUCED = { 'prefers-reduced-motion': 'reduce' };

/** A text of so many signs, each word another one. */
const textOf = (signs) => Array.from({ length: signs }, (sign, at) => ` ${at}`).join('').slice(1, signs + 1);

/** A page with a writer, each value it shows kept in `window.shown`, and its clock in `window.clock`. */
async function writerPage(options) {
  const opened = await clientPage({ modules, ...options });
  await opened.call(({ write, page }) => {
    window.clock = page.clockByHand();
    window.shown = [];
    window.writer = write.createWriter((value) => window.shown.push(structuredClone(value)));
  });

  return {
    ...opened,
    write: (value) => opened.call((loaded, json) => window.writer.write(json), JSON.stringify(value)),
    run: (ms) => opened.call((loaded, time) => window.clock.run(time), ms),
    /** Every value shown since the last look. */
    shown: () => opened.call(() => window.shown.splice(0)),
  };
}

describe('write-out', () => {
  test('a text of 600 signs has grown at each look until the next part comes 3 seconds later, and goes on growing with it', async () => {
    const { call } = await writerPage();
    const [first, second] = [textOf(600), textOf(1200)];

    const looks = await call((loaded, ...parts) => parts.map((part) => {
      window.writer.write(JSON.stringify(part));
      return Array.from({ length: 30 }, () => {
        window.clock.run(100);
        return window.shown.at(-1);
      });
    }), first, second);

    const lengths = looks.flat().map((text) => text.length);
    assert.deepStrictEqual(looks.flat().filter((text) => !second.startsWith(text)), [], 'what stands is always the start of the text');
    assert.deepStrictEqual(lengths.filter((length, at) => at > 0 && length <= lengths[at - 1]), [], `it never stands still: ${lengths.join(', ')}`);
    assert.ok(lengths[29] < 600, `the next part is there before the first is written out: ${lengths[29]}`);
  });

  test('an object is written in the order the AI wrote it: step 1 is whole before step 2 begins, and the hint comes last', async () => {
    const opened = await writerPage();
    const answer = { steps: ['Take 3 from both sides of it.', 'Divide what is left by two.'], hint: 'What is left of it then?' };

    await opened.write(answer);
    await opened.run(5000);

    const shown = await opened.shown();
    const texts = shown.map(({ steps = [], hint }) => [...steps, ...(hint === undefined ? [] : [hint])]);
    const whole = [...answer.steps, answer.hint];
    for (const said of texts) {
      assert.deepStrictEqual(said.slice(0, -1), whole.slice(0, said.length - 1), 'every text but the last one is whole');
      assert.ok(whole[said.length - 1].startsWith(said.at(-1)));
    }
    assert.deepStrictEqual([1, 2, 3].filter((count) => !texts.some((said) => said.length === count && said.at(-1) !== whole[count - 1])), [], 'each of the three is seen growing');
    assert.deepStrictEqual(shown.at(-1), answer);
  });

  test('a new text keeps the signs it shares with what stands, and is written anew from there', async () => {
    const opened = await writerPage();
    await opened.write('Once upon a time');
    await opened.run(5000);
    assert.strictEqual((await opened.shown()).at(-1), 'Once upon a time', 'the premise');

    await opened.write('Once upon no end of long and rainy days');
    await opened.run(5000);

    const shown = await opened.shown();
    assert.deepStrictEqual(shown.filter((text) => !'Once upon no end of long and rainy days'.startsWith(text) || text.length < 'Once upon '.length), []);
    assert.ok(shown.length > 2, 'the rest is written out, not told whole');
    assert.strictEqual(shown.at(-1), 'Once upon no end of long and rainy days');
  });

  test('a shorter text loses its end at once', async () => {
    const opened = await writerPage();
    await opened.write('Once upon a time');
    await opened.run(5000);
    await opened.shown();

    await opened.write('Once');
    await opened.run(1);

    assert.deepStrictEqual([...new Set(await opened.shown())], ['Once']);
  });

  for (const [named, stood, next] of [
    ['a number', 5, 8],
    ['a number of an object', { done: 3, of: 10 }, { done: 4, of: 10 }],
    ['a number beside a text that stays', { step: 1, text: 'Take 3' }, { step: 2, text: 'Take 3' }],
    ['a yes that becomes a no', true, false],
  ]) {
    test(`${named} is no text to write out: the change is told whole, in one step`, async () => {
      const opened = await writerPage();
      await opened.write(stood);
      await opened.run(5000);
      assert.deepStrictEqual((await opened.shown()).at(-1), stood, 'the premise');

      await opened.write(next);
      await opened.run(5000);

      assert.deepStrictEqual(await opened.shown(), [next]);
    });
  }

  test('a number that changes beside a text that grows is there at once, and the text goes on from where it stood', async () => {
    const opened = await writerPage();
    const [stood, next] = [{ step: 1, text: 'Take 3' }, { step: 2, text: 'Take 3 from both sides of it' }];
    await opened.write(stood);
    await opened.run(5000);
    await opened.shown();

    await opened.write(next);
    await opened.run(5000);

    const shown = await opened.shown();
    assert.deepStrictEqual(shown.filter(({ step, text }) => step !== 2 || !text?.startsWith(stood.text) || !next.text.startsWith(text)), []);
    assert.ok(shown.length > 5, 'the text grew');
    assert.deepStrictEqual(shown.at(-1), next);
  });

  test('with reduced motion each part is told once and whole', async () => {
    const opened = await writerPage({ media: REDUCED });
    const parts = [textOf(300), textOf(600)];

    for (const part of parts) {
      await opened.write(part);
      await opened.run(3000);
    }

    assert.deepStrictEqual(await opened.shown(), parts);
  });

  test('on a page in the background a part is told whole', async (t) => {
    const opened = await writerPage();
    const cover = await opened.page.browserContext().newPage();
    await cover.bringToFront();
    await t.waitFor(async () => assert.strictEqual(await opened.call(() => document.visibilityState), 'hidden'), { timeout: SPAWN_TIMEOUT });

    await opened.write(textOf(600));

    // No frame was drawn, as none is on such a page
    assert.deepStrictEqual(await opened.shown(), [textOf(600)]);
  });

  test('stopped in the middle of a text it shows nothing more', async () => {
    const opened = await writerPage();
    await opened.write(textOf(600));
    await opened.run(500);
    assert.ok((await opened.shown()).at(-1).length < 600, 'the premise: the text is under way');

    await opened.call(() => window.writer.stop());
    await opened.run(5000);

    assert.deepStrictEqual(await opened.shown(), []);
  });

  test('no part of a text ends in the middle of an emoji', async () => {
    const opened = await writerPage();
    const swarm = '🐝'.repeat(150);

    await opened.write(swarm);
    await opened.run(5000);

    // Asked in the page: half an emoji does not come out of it as such
    assert.strictEqual(await opened.call(() => window.shown.filter((text) => !text.isWellFormed()).length), 0);
    const shown = await opened.shown();
    assert.ok(shown.length > 10, 'the premise: it is written out');
    assert.strictEqual(shown.at(-1), swarm);
  });
});
