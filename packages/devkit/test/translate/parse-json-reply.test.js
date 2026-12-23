/**
 * parseJsonReply: the one reader of a model's JSON reply, for the backend's AI
 * providers and the translation engine. It answers the object or the array the
 * reply holds, or throws naming the provider: a caller never gets the raw text,
 * and never a piece of a reply that was cut off.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');

const { parseJsonReply } = require('@omega.js/devkit/parse-json-reply');

const SCORES = { scores: [{ id: 'src_1', fit: 9 }] };
const JSON_TEXT = '{"scores":[{"id":"src_1","fit":9}]}';

describe('parseJsonReply: what it reads', () => {
  test('a bare object and a bare array are answered as they are', () => {
    assert.deepStrictEqual(parseJsonReply(JSON_TEXT, 'openai'), SCORES);
    assert.deepStrictEqual(parseJsonReply('["hola","adios"]', 'openai'), ['hola', 'adios']);
  });

  for (const [around, text] of [
    ['in code fences', `\`\`\`json\n${JSON_TEXT}\n\`\`\``],
    ['with a sentence before it', `Here are the scores:\n${JSON_TEXT}`],
    ['with a sentence after it', `${JSON_TEXT}\nLet me know if you want more.`],
    ['in fences between two sentences', `Here are the scores:\n\`\`\`json\n${JSON_TEXT}\n\`\`\`\nLet me know if you want more.`],
  ]) {
    test(`JSON ${around} is the same object`, () => {
      assert.deepStrictEqual(parseJsonReply(text, 'openai'), SCORES);
    });
  }

  test('an array whose strings hold braces and brackets is answered whole', () => {
    assert.deepStrictEqual(parseJsonReply('["close ] it", "open { it", "} both ["]', 'openai'), ['close ] it', 'open { it', '} both [']);
  });
});

describe('parseJsonReply: what it refuses', () => {
  test('text with no JSON throws, naming the provider and quoting its first 200 characters', () => {
    const start = 'a'.repeat(200);

    assert.throws(() => parseJsonReply(`${start}bcd`, 'anthropic'), {
      message: `anthropic sent no readable JSON: no object or array in it. The reply starts: "${start}"`,
    });
  });

  test('an empty reply and an undefined one throw saying the reply is empty', () => {
    for (const reply of ['', undefined]) {
      assert.throws(() => parseJsonReply(reply, 'claude-code'), { message: 'claude-code sent no readable JSON: the reply is empty' });
    }
  });

  test('a reply cut off midway throws, and never answers the whole object inside it', () => {
    for (const cut of ['{"scores":[{"id":"src_1","fit":9},{"id":"src_2"', '[{"id":"src_1","fit":9},{"id":"src_2"']) {
      assert.throws(() => parseJsonReply(cut, 'openai'), { message: /^openai sent no readable JSON: / });
    }
  });

  test('a bare null and a bare number throw', () => {
    for (const reply of ['null', '42']) {
      assert.throws(() => parseJsonReply(reply, 'openai'), { message: /^openai sent no readable JSON: no object or array in it/ });
    }
  });
});
