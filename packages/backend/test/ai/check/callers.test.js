/**
 * Test: what omega itself asks an AI is checked first like any other text (libraries/infer-contact.js
 * and libraries/email/generators/lib/)
 *
 * The address of a signup, the sources of a newsletter and the scene of a picture were written by
 * somebody else. A harmful one ends there as a refusal of the AI does: a signup goes on with no
 * name, and a picture gets its placeholder. The filter of the sources is email/newsletter/filter.test.js's.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { inferContact } = require('../../../dist/omega/libraries/infer-contact.js');
const { generateStructure } = require('../../../dist/omega/libraries/email/generators/lib/structure.js');
const image = require('../../../dist/omega/libraries/email/generators/lib/image-illustrator.js');
const svg = require('../../../dist/omega/libraries/email/generators/lib/svg-illustrator.js');
const { BLOCKED, finds, ownAi } = require('../../lib/_model-server.js');
const { assertNoneHolds } = require('../../lib/_request-lines.js');

const ADDRESS = 'quentin.featherstone@example.com';
const SUMMARY = 'Three platforms now verify business identity.';
const SCENE = 'A harbour at dawn';
const NEWSLETTER = { brand: { id: 'acme', name: 'Acme', color: '#5B5BFF' }, newsletterConfig: { template: 'clean', provider: { svg: 'openai' } } };
const SOURCES = [{ id: 'src_1', subject: 'Platforms tighten identity checks', ai: { headline: 'Platforms tighten identity checks', summary: SUMMARY, takeaways: [] } }];

const drawWith = ({ generateSectionImage }) => ({ ctx }) => generateSectionImage({ ...NEWSLETTER, imagePrompt: SCENE, ai: ctx.ai, ctx });

// Each caller: its run, the text it sends of somebody else's, and a reply it accepts
const CALLERS = {
  'the name behind an address': {
    run: ({ ctx }) => inferContact(ADDRESS, ctx),
    sends: ADDRESS,
    reply: '{"firstName":"Quentin","lastName":"Featherstone","company":"","confidence":0.9}',
  },
  'a newsletter\'s structure': {
    run: ({ ctx }) => generateStructure({ ...NEWSLETTER, sources: SOURCES, ai: ctx.ai, ctx }),
    sends: SUMMARY,
    reply: JSON.stringify(require('../../fixtures/email/clean.json')),
  },
  'a newsletter\'s picture': { run: drawWith(image), sends: SCENE, reply: 'a picture' },
  'a newsletter\'s drawn picture': {
    run: drawWith(svg),
    sends: SCENE,
    reply: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><rect width="800" height="400" fill="#5B5BFF"/></svg>',
  },
};

describe('What omega itself asks an AI', () => {
  for (const [what, { run, sends, reply }] of Object.entries(CALLERS)) {
    test(`${what}: the text is checked before it is sent`, async (t) => {
      const world = ownAi(t, { turns: [reply] });

      await run(world);

      assert.strictEqual(world.checks.length, 1);
      const { input } = world.checks[0].body;
      assert.ok(input.some((text) => text.includes(sends)), JSON.stringify(input));
    });
  }
});

describe('A harmful text among what omega asks an AI', () => {
  /** One caller's run whose own text is harmful, the model never being asked. */
  async function blocked(t, what, ended = (run) => run) {
    const { run, sends } = CALLERS[what];
    const world = ownAi(t, { check: finds(sends) });
    const answer = await ended(run(world));

    assert.ok(world.checks.length > 0, 'the text was not checked');
    assert.deepStrictEqual(world.requests, []);

    return { ...world, answer };
  }

  test('an address gives no name, and no line of a normal run holds it', async (t) => {
    const { answer, logs } = await blocked(t, 'the name behind an address');

    assert.deepStrictEqual(answer, { firstName: '', lastName: '', company: '', confidence: 0, method: 'none' });
    assertNoneHolds(logs, [ADDRESS]);
  });

  test('the sources of a newsletter end its structure', async (t) => {
    await blocked(t, 'a newsletter\'s structure', (run) => assert.rejects(run, BLOCKED));
  });

  for (const what of ['a newsletter\'s picture', 'a newsletter\'s drawn picture']) {
    test(`the scene of ${what} gives its placeholder`, async (t) => {
      const { answer } = await blocked(t, what);

      assert.strictEqual(answer.fallback, true);
    });
  }
});
