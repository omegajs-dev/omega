/**
 * `text-case`: the ONE home of the casing rules that turn an id or a word into
 * display text. Each rule is its own function, named for what it does, and
 * every caller in web, backend, the manager and template-kit imports it.
 *
 * Each rule takes a string and refuses anything else by name, so an absent
 * value fails where it is passed instead of printing "Undefined".
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const textCase = require('../../../src/modules/text-case.js');

// [rule, input, output, what the row proves]
const TABLE = [
  ['upperFirst', 'monthly', 'Monthly', 'the first letter goes up'],
  ['upperFirst', 'español', 'Español', 'a non-ASCII first letter goes up too'],
  ['upperFirst', 'iOS', 'IOS', 'the rest stays exactly as written'],
  ['upperFirst', '', '', 'the empty string stays empty'],

  ['titleCase', 'hello WORLD', 'Hello World', 'each word: first up, the rest down'],
  ['titleCase', 'jOHN dOE', 'John Doe', 'a mixed-case name is normalized'],
  ['titleCase', 'new  york', 'New  York', 'every space is kept as written'],
  ['titleCase', 'growth-hacks', 'Growth-hacks', 'a hyphen is part of its word'],
  ['titleCase', '', '', 'the empty string stays empty'],

  ['humanize', 'time-tracking-tools', 'Time Tracking Tools', 'a hyphen is a word break'],
  ['humanize', 'work__life--balance ', 'Work Life Balance', 'a run of separators is one break, the edges trimmed'],
  ['humanize', 'getting_started', 'Getting Started', 'an underscore is a word break'],
  ['humanize', 'API-reference', 'Api Reference', 'each word: first up, the rest down'],
  ['humanize', '', '', 'the empty string stays empty'],

  ['kebabTitle', 'case-studies', 'Case Studies', 'each hyphen becomes one space'],
  ['kebabTitle', 'acme-demo', 'Acme Demo', 'a brand id reads as its default name'],
  ['kebabTitle', 'API-reference', 'API Reference', 'the rest of each word stays as written'],
  ['kebabTitle', 'getting_started', 'Getting_started', 'an underscore is part of its word'],
  ['kebabTitle', '', '', 'the empty string stays empty'],

  ['sentenceCase', 'credits', 'Credits', 'one word: first up'],
  ['sentenceCase', 'maxStoredMessages', 'Max stored messages', 'camelCase humps are word breaks, every word down'],
  ['sentenceCase', 'training_data', 'Training data', 'an underscore is a word break'],
  ['sentenceCase', 'ai-requests', 'Ai requests', 'a hyphen is a word break'],

  ['camelCase', 'signed-dir', 'signedDir', 'a hyphen goes and the letter after it goes up'],
  ['camelCase', 'min-best-practices', 'minBestPractices', 'every hyphen in the name'],
  ['camelCase', 'foo-2x', 'foo2x', 'a hyphen before a digit goes too'],
  ['camelCase', 'fill', 'fill', 'a name with no hyphen stays as written'],
];

const RULES = ['upperFirst', 'titleCase', 'humanize', 'kebabTitle', 'sentenceCase', 'camelCase'];

describe('text-case', () => {
  for (const [rule, input, output, proves] of TABLE) {
    test(`${rule}(${JSON.stringify(input)}) -> ${JSON.stringify(output)}: ${proves}`, () => {
      assert.strictEqual(textCase[rule](input), output);
    });
  }

  for (const rule of RULES) {
    test(`${rule} refuses anything but a string, naming itself and the type`, () => {
      assert.throws(() => textCase[rule](undefined), { name: 'TypeError', message: `${rule} takes a string, got undefined` });
      assert.throws(() => textCase[rule](null), { name: 'TypeError', message: `${rule} takes a string, got object` });
      assert.throws(() => textCase[rule](42), { name: 'TypeError', message: `${rule} takes a string, got number` });
    });
  }
});
