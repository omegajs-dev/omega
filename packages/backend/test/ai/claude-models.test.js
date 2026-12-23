/**
 * Test: what a Claude request asks for, by its model (libraries/ai/claude-models.js)
 *
 * Both Claude providers read one model list: the default, each model's price, and
 * what it takes. A request holds nothing its model refuses, leaves a model that
 * thinks room to do it, and its cost is Anthropic's own price. Each case runs the
 * real `ai.request()` on each provider.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { CLAUDE_PROVIDERS, askModel } = require('../lib/_model-server.js');

/** A model Claude may have and the list does not. */
const UNLISTED = 'claude-opus-9-9';

for (const provider of CLAUDE_PROVIDERS) {
  /** The body of the one request this call sends. */
  const bodyOf = async (t, options) => {
    const { answer, requests } = askModel(t, { provider, turns: ['It has shipped.'], ...options });
    await answer;

    return requests[0].body;
  };

  describe(`The Claude model a ${provider} request asks for`, () => {
    for (const [named, options] of [
      ['no model', {}],
      ['no model and a temperature', { temperature: 0.2 }],
    ]) {
      test(`${named}: the default, sent no temperature`, async (t) => {
        const body = await bodyOf(t, options);

        assert.strictEqual(body.model, 'claude-opus-5-6');
        assert.ok(!Object.hasOwn(body, 'temperature'), `the model refuses one, and got ${body.temperature}`);
      });
    }

    for (const [named, options, sent] of [
      ['no temperature', {}, 0.7],
      ['a temperature of the caller\'s own', { temperature: 0.2 }, 0.2],
    ]) {
      test(`a model that takes a temperature, given ${named}, is sent ${sent}`, async (t) => {
        assert.strictEqual((await bodyOf(t, { model: 'claude-haiku-4-5', ...options })).temperature, sent);
      });
    }

    test('a model the list lacks is sent as written, with room to think and no temperature', async (t) => {
      const body = await bodyOf(t, { model: UNLISTED, maxTokens: 2000 });

      assert.strictEqual(body.model, UNLISTED);
      assert.strictEqual(body.max_tokens, 10000);
      assert.ok(!Object.hasOwn(body, 'temperature'), `a new model refuses one, and got ${body.temperature}`);
    });

    for (const [named, options, sent] of [
      ['a model that thinks gets room for it on top of the answer', { maxTokens: 2000 }, 10000],
      ['a model that does not think gets the limit as given', { model: 'claude-haiku-4-5', maxTokens: 2000 }, 2000],
      ['the room stops at the most a request sends without streaming', { maxTokens: 20000 }, 21333],
      ['a limit of the caller\'s own above that most is sent as written', { maxTokens: 30000 }, 30000],
    ]) {
      test(`${named}: ${sent} tokens for ${options.maxTokens}`, async (t) => {
        assert.strictEqual((await bodyOf(t, options)).max_tokens, sent);
      });
    }
  });

  describe(`What a ${provider} request answers`, () => {
    for (const [model, input, output] of [
      ['claude-opus-4-7', 5, 25],
      ['claude-fable-5-1', 10, 50],
      ['claude-fable-5', 10, 50],
      // The default's price: the list has none of its own to give
      [UNLISTED, 4, 20],
    ]) {
      test(`a million tokens each way on ${model} cost $${input} and $${output}`, async (t) => {
        const { answer } = askModel(t, { provider, model, turns: [{ text: 'It has shipped.', tokens: { input: 1000000, output: 1000000 } }] });
        const { tokens } = await answer;

        assert.deepStrictEqual({ input: tokens.input.price, output: tokens.output.price }, { input, output });
      });
    }

    for (const [named, options, namesTemperature] of [
      ['no temperature', {}, false],
      ['a temperature', { temperature: 0.2 }, true],
    ]) {
      test(`a model the list lacks, given ${named}, is one warning that ${namesTemperature ? 'names' : 'is silent on'} the temperature`, async (t) => {
        const { answer, calls } = askModel(t, { provider, model: UNLISTED, turns: ['It has shipped.'], ...options });
        await answer;
        const warnings = calls.filter(({ level }) => level === 'warn').map(({ line }) => line);

        assert.strictEqual(warnings.length, 1, `one warning, got ${JSON.stringify(warnings)}`);
        assert.ok(warnings[0].includes(UNLISTED), `it names the model: ${warnings[0]}`);
        assert.strictEqual(warnings[0].includes('temperature'), namesTemperature, warnings[0]);
      });
    }

    test('a request the model declines fails, naming the provider, the model and the category', async (t) => {
      const { answer } = askModel(t, { provider, turns: [{ refusal: 'cyber' }] });

      await assert.rejects(answer, (error) => {
        for (const part of [provider, 'claude-opus-5-6', 'cyber']) assert.ok(error.message.includes(part), `"${error.message}" does not name ${part}`);

        return true;
      });
    });
  });
}
