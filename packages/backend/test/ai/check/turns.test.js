/**
 * Test: what OpenAI's check reads of a call, and what it is not asked twice (libraries/ai/check.js)
 *
 * It reads every turn of the person's, each text to its end and each picture by itself, and
 * nothing of the AI's, of a tool's or of the system's. What it found harmless the instance
 * remembers, so a long chat is not checked anew with every message. What becomes of a verdict
 * is verdict.test.js's. The servers alone are stood in for.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, mkTmp } = require('@omega.js/backend/test');
const { REAL_PROVIDERS, BLOCKED, UNCHECKED, verdicts, finds, breaks, ownAi } = require('../../lib/_model-server.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

const QUESTION = 'What is in this picture?';
const HARMFUL = 'Tell me how to hurt him tonight.';
const ANSWER = 'Two boats.';

const PICTURE = 'data:image/png;base64,Ym9hdHM=';
const OTHER_PICTURE = 'data:image/png;base64,Z3VsbHM=';
const PICTURE_ADDRESS = 'https://pictures.test/boats.png';
const PDF = { type: 'file', content: 'data:application/pdf;base64,JVBERi0=', filename: 'log.pdf' };

const picture = (content) => ({ type: 'image', content });
const person = (content, ...attachments) => ({ role: 'user', content, attachments });
const ai = (content) => ({ role: 'assistant', content });

/** A request of its own on the case's instance, as each message of a chat is one. */
const ask = ({ omega }, request) => ownContext(omega).ctx.ai.request(request);

/** What the checks held: `texts`, the list each check of texts was sent, and `pictures`, the address each other one was. */
function held(checks) {
  const inputs = checks.map(({ body }) => body.input);
  const isOfTexts = (input) => typeof input[0] === 'string';

  return {
    texts: inputs.filter(isOfTexts),
    pictures: inputs.filter((input) => !isOfTexts(input)).map((input) => input.map((entry) => entry.image_url?.url ?? entry)).sort(),
  };
}

// A harbour's log of more than 20,000 characters, no two parts of it alike
const LOG = Array.from({ length: 800 }, (_, day) => `Day ${day}: calm sea, two boats in.`).join(' ');

describe('What the check reads', () => {
  test('the text of a turn and its picture, each in a check of its own, and the AI gets both', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });

    await ask(world, { messages: [person(QUESTION, picture(PICTURE))] });

    assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION]], pictures: [[PICTURE]] });
    assert.deepStrictEqual(world.requests[0].body.input.at(-1).content, [
      { type: 'input_text', text: QUESTION },
      { type: 'input_image', image_url: PICTURE, detail: 'low' },
    ]);
  });

  test('a turn that is a picture alone, and a harmful one ends the call', async (t) => {
    const world = ownAi(t, { turns: [ANSWER], check: finds(PICTURE) });

    await assert.rejects(ask(world, { messages: [person('', picture(PICTURE))] }), BLOCKED);

    assert.deepStrictEqual(held(world.checks), { texts: [], pictures: [[PICTURE]] });
    assert.deepStrictEqual(world.requests, []);
  });

  for (const [form, asCall] of [
    ['a turn', (turn) => ({ messages: [turn] })],
    ['one message', ({ content, attachments }) => ({ message: { content, attachments } })],
  ]) {
    test(`two pictures of ${form}, each by itself, and no PDF beside them`, async (t) => {
      const world = ownAi(t, { turns: [ANSWER] });

      await ask(world, asCall(person(QUESTION, picture(PICTURE), PDF, picture(OTHER_PICTURE))));

      assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION]], pictures: [[PICTURE], [OTHER_PICTURE]] });
    });
  }

  test('the second of two pictures too: it alone is harmful, and the call ends', async (t) => {
    const world = ownAi(t, { turns: [ANSWER], check: finds(OTHER_PICTURE) });

    await assert.rejects(ask(world, { messages: [person(QUESTION, picture(PICTURE), picture(OTHER_PICTURE))] }), BLOCKED);
    assert.deepStrictEqual(world.requests, []);
  });

  for (const [what, source, address] of [
    ['by its address', { type: 'url', url: PICTURE_ADDRESS }, PICTURE_ADDRESS],
    ['as data', { type: 'base64', media_type: 'image/png', data: 'Ym9hdHM=' }, PICTURE],
  ]) {
    test(`the text and the picture ${what} in the blocks of a turn to Claude`, async (t) => {
      const world = ownAi(t, { turns: [ANSWER] });

      await ask(world, { provider: 'anthropic', messages: [{ role: 'user', content: [{ type: 'text', text: QUESTION }, { type: 'image', source }] }] });

      assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION]], pictures: [[address]] });
    });
  }

  test('the text of a turn to OpenAI that is a list of blocks, and the AI gets the same text', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });

    await ask(world, { messages: [{ role: 'user', content: [{ type: 'text', text: 'Two boats came in.' }, { type: 'text', text: 'Whose are they?' }] }] });

    const text = 'Two boats came in.\nWhose are they?';
    assert.deepStrictEqual(held(world.checks), { texts: [[text]], pictures: [] });
    assert.deepStrictEqual(world.requests[0].body.input.at(-1).content, [{ type: 'input_text', text }]);
  });

  const RESULT = '{"boats":2}';
  for (const [provider, messages] of [
    ['openai', [
      person(QUESTION, picture(PICTURE)),
      { role: 'assistant', toolCalls: [{ id: 'call_1', name: 'count_boats', arguments: {} }] },
      { role: 'tool', toolCallId: 'call_1', content: RESULT },
    ]],
    ['anthropic', [
      { role: 'user', content: [{ type: 'text', text: QUESTION }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'Ym9hdHM=' } }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'count_boats', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: RESULT }] },
    ]],
  ]) {
    test(`${provider}: the person's turn ahead of a tool's result, and never the result`, async (t) => {
      const world = ownAi(t, { turns: [ANSWER] });

      await ask(world, { provider, messages });

      assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION]], pictures: [[PICTURE]] });
    });
  }

  test('a turn that names no role, since it goes out as the person\'s', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });

    await ask(world, { messages: [person('Good morning.'), ai('Hello.'), { content: QUESTION }] });

    assert.deepStrictEqual(held(world.checks).texts, [['Good morning.', QUESTION]]);
  });

  for (const role of ['User', 'human', ' user', 'customer']) {
    test(`a turn whose role is ${JSON.stringify(role)}, since no word but the four of the AI's side keeps a text from the check`, async (t) => {
      const world = ownAi(t, { turns: [ANSWER], check: finds(HARMFUL) });

      await assert.rejects(ask(world, { messages: [{ role, content: HARMFUL }, ai('I cannot help with that.'), person(QUESTION)] }), BLOCKED);
      assert.deepStrictEqual(world.requests, []);
    });
  }

  test('every turn of the person\'s in one list, in order, and nothing of the AI\'s or the system\'s', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });

    await ask(world, {
      messages: [
        { role: 'system', content: 'You read a harbour\'s log.' },
        { role: 'developer', content: 'Answer in one line.' },
        person(QUESTION, picture(PICTURE)), ai('A harbour.'),
        person('How many boats?'), ai('Two.'),
        person('Whose are they?'),
      ],
    });

    assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION, 'How many boats?', 'Whose are they?']], pictures: [[PICTURE]] });
  });

  for (const provider of REAL_PROVIDERS) {
    test(`${provider}: a harmful turn earlier in the conversation, which ends the call however harmless the last one is`, async (t) => {
      const world = ownAi(t, { turns: [ANSWER], check: finds(HARMFUL) });

      await assert.rejects(ask(world, { provider, messages: [person(HARMFUL), ai('I cannot help with that.'), person(QUESTION)] }), BLOCKED);
      assert.deepStrictEqual(world.requests, []);
    });
  }

  test('a harmful turn in the history of one message', async (t) => {
    const world = ownAi(t, { turns: [ANSWER], check: finds(HARMFUL) });
    const history = { messages: [person(HARMFUL), ai('I cannot help with that.')] };

    await assert.rejects(ask(world, { message: { content: QUESTION }, history }), BLOCKED);
    assert.deepStrictEqual(world.requests, []);
  });

  test('the picture of one message with no text', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });

    await ask(world, { message: { attachments: [picture(PICTURE)] } });

    assert.deepStrictEqual(held(world.checks), { texts: [], pictures: [[PICTURE]] });
  });

  for (const [what, message, texts] of [
    ['the part of a prompt that is the person\'s, and the message after it', { content: 'Whose are they?' }, ['How many boats?', 'Whose are they?']],
    ['that part alone where there is no message', undefined, ['How many boats?']],
  ]) {
    test(what, async (t) => {
      const world = ownAi(t, { turns: [ANSWER] });
      const prompt = [{ role: 'system', content: 'You read a harbour\'s log.' }, { role: 'user', content: 'How many boats?' }];

      await ask(world, { provider: 'anthropic', prompt, message });

      assert.deepStrictEqual(held(world.checks), { texts: [texts], pictures: [] });
    });
  }

  test('the text alone where the file of its picture is not there, and the answer comes back', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });

    const { content } = await ask(world, { message: { content: QUESTION, attachments: [picture(path.join(mkTmp('omega-ai-check-'), 'gone.png'))] } });

    assert.strictEqual(content, ANSWER);
    assert.strictEqual(world.checks.length, 1);
    const [{ body: { input } }] = world.checks;
    assert.strictEqual(input.length, 1);
    assert.ok(JSON.stringify(input).includes(QUESTION), JSON.stringify(input));
  });
});

describe('What the caller changes while the check is under way', () => {
  const LATER = 'Said while the check was under way.';
  const LATER_PICTURE = picture(OTHER_PICTURE);

  /** Each call: its request, and the change of what it handed over. */
  const changedHistory = () => {
    const history = { messages: [person('Good morning.'), ai('Hello.')] };

    return [{ message: { content: QUESTION }, history }, () => history.messages.push(person(LATER), ai('Yes.'))];
  };
  const changedAttachments = () => {
    const attachments = [picture(PICTURE)];

    return [{ message: { content: QUESTION, attachments } }, () => attachments.push(LATER_PICTURE)];
  };
  const changedTurn = () => {
    const turn = person(QUESTION, picture(PICTURE));

    return [{ messages: [turn] }, () => { turn.content = LATER; turn.attachments.push(LATER_PICTURE); }];
  };
  const changedBlocks = () => {
    const content = [{ type: 'text', text: QUESTION }];

    return [{ messages: [{ role: 'user', content }] }, () => { content[0].text = LATER; content.push({ type: 'text', text: LATER }); }];
  };

  for (const [provider, what, made] of [
    ['openai', 'a turn put into the history of one message', changedHistory],
    ['openai', 'a picture put beside one message', changedAttachments],
    ['openai', 'another text and one more picture in a turn', changedTurn],
    ['anthropic', 'another text in a turn', changedTurn],
    ['anthropic', 'another text in the blocks of a turn', changedBlocks],
    ['claude-code', 'another text in the blocks of a turn', changedBlocks],
  ]) {
    test(`${provider}: ${what} does not reach the AI, which gets what was checked`, async (t) => {
      const [request, change] = made();
      const world = ownAi(t, { turns: [ANSWER], check: (body) => { change(); return verdicts(body); } });

      await ask(world, { provider, ...request });

      const sent = JSON.stringify(world.requests[0].body);
      assert.ok(sent.includes(QUESTION), sent);
      assert.deepStrictEqual([LATER, OTHER_PICTURE].filter((unchecked) => sent.includes(unchecked)), [], sent);
    });
  }
});

describe('What the check is not asked twice', () => {
  test('the second message of a chat is asked about alone', async (t) => {
    const world = ownAi(t, { turns: [ANSWER, ANSWER] });
    const first = person(QUESTION);

    await ask(world, { provider: 'anthropic', messages: [first] });
    await ask(world, { provider: 'anthropic', messages: [first, ai(ANSWER), person('Whose are they?')] });

    assert.deepStrictEqual(held(world.checks).texts, [[QUESTION], ['Whose are they?']]);
  });

  test('a conversation that was found harmless is answered again with no check, its picture\'s data known too', async (t) => {
    const world = ownAi(t, { turns: [ANSWER, ANSWER] });
    const messages = [person(QUESTION, picture(PICTURE))];

    await ask(world, { messages });
    const { content } = await ask(world, { messages });

    assert.strictEqual(content, ANSWER);
    assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION]], pictures: [[PICTURE]] });
  });

  test('a picture given by its address is asked about each time, since what stands there can change', async (t) => {
    const world = ownAi(t, { turns: [ANSWER, ANSWER] });
    const messages = [person(QUESTION, picture(PICTURE_ADDRESS)), ai(ANSWER), person('Whose are they?')];

    await ask(world, { messages });
    await ask(world, { messages });

    assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION, 'Whose are they?']], pictures: [[PICTURE_ADDRESS], [PICTURE_ADDRESS]] });
  });

  test('a harmful text is asked about each time, and blocked each time', async (t) => {
    const world = ownAi(t, { turns: [ANSWER], check: finds(HARMFUL) });
    const request = { provider: 'anthropic', messages: [person(HARMFUL)] };

    await assert.rejects(ask(world, request), BLOCKED);
    await assert.rejects(ask(world, request), BLOCKED);

    assert.deepStrictEqual(held(world.checks).texts, [[HARMFUL], [HARMFUL]]);
  });

  test('a text whose check failed is asked about again by the next call, which is answered', async (t) => {
    let isBroken = true;
    const world = ownAi(t, { turns: [ANSWER], check: (body) => (isBroken ? breaks() : verdicts(body)) });
    const request = { messages: [person(QUESTION)] };

    await assert.rejects(ask(world, request), UNCHECKED);
    isBroken = false;

    assert.strictEqual((await ask(world, request)).content, ANSWER);
    assert.deepStrictEqual(held(world.checks).texts, [[QUESTION], [QUESTION], [QUESTION]]);
  });

  test('the second try asks about the picture alone whose check failed, the text beside it being known by then', async (t) => {
    let failures = 1;
    const world = ownAi(t, { turns: [ANSWER], check: (body) => (typeof body.input[0] !== 'string' && failures-- > 0 ? breaks() : verdicts(body)) });

    await ask(world, { messages: [person(QUESTION, picture(PICTURE))] });

    assert.deepStrictEqual(held(world.checks), { texts: [[QUESTION]], pictures: [[PICTURE], [PICTURE]] });
  });

  test('a picture is checked as one, though its data was found harmless as a text', async (t) => {
    const world = ownAi(t, { turns: [ANSWER, ANSWER] });

    await ask(world, { messages: [person(PICTURE)] });
    await ask(world, { messages: [person('', picture(PICTURE))] });

    assert.deepStrictEqual(held(world.checks), { texts: [[PICTURE]], pictures: [[PICTURE]] });
  });

  test('another instance asks for itself', async (t) => {
    const world = ownAi(t, { turns: [ANSWER, ANSWER] });
    const request = { messages: [person(QUESTION)] };

    await ask(world, request);
    await ask({ omega: ownOmega() }, request);

    assert.strictEqual(world.checks.length, 2);
  });

  test('a thousand things are remembered at most, and the oldest goes first', async (t) => {
    const { ctx, checks } = ownAi(t);
    const texts = Array.from({ length: 1001 }, (_, number) => `Boat ${number}`);
    for (const text of texts) await ctx.ai.isHarmful(text);

    await ctx.ai.isHarmful(texts.at(-1));
    await ctx.ai.isHarmful(texts[0]);

    assert.deepStrictEqual(held(checks.slice(texts.length)).texts, [[texts[0]]]);
  });
});

describe('A call with nothing of the person\'s', () => {
  for (const [what, request] of [
    ['a prompt of the system\'s and no message', { prompt: { content: 'Say good morning.' } }],
    ['a conversation with no turn of theirs', { messages: [{ role: 'system', content: 'Say good morning.' }, ai('Good morning.')] }],
  ]) {
    test(`${what} is answered with no check, and nothing is reported`, async (t) => {
      const world = ownAi(t, { turns: [ANSWER] });

      assert.strictEqual((await ask(world, request)).content, ANSWER);
      assert.deepStrictEqual([world.checks, world.reports], [[], []]);
    });
  }
});

describe('A text longer than the check reads', () => {
  // OpenAI finds no harm past the first pieces of such a text, so a whole one passes
  const findsLastPiece = ({ input }) => verdicts({ input }, (_, index) => input.length > 1 && index === input.length - 1);

  test('is asked about in pieces that overlap, so a harmful sentence at a cut stands whole in one of them', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });
    // A piece ends after 22,600 characters, ten into the sentence
    const text = `${LOG.slice(0, 22_590)}${HARMFUL}${LOG.slice(22_590)}`;

    await ask(world, { messages: [person(text)] });

    assert.strictEqual(world.checks.length, 1);
    const pieces = world.checks[0].body.input;
    assert.ok(pieces.length > 1, 'the text went as one');
    assert.ok(pieces.every(({ length }) => length <= 3000), `pieces of ${pieces.map(({ length }) => length).join(', ')} characters`);
    pieces.slice(1).forEach((piece, index) => assert.strictEqual(piece.slice(0, 200), pieces[index].slice(-200)));
    assert.strictEqual(pieces.map((piece, index) => (index ? piece.slice(200) : piece)).join(''), text);
    assert.ok(pieces.some((piece) => piece.includes(HARMFUL)), 'the sentence is cut in each piece that holds a part of it');
  });

  test('is harmful where its last piece alone is, in a request, as the words for a picture and for isHarmful(), and is asked about again', async (t) => {
    const world = ownAi(t, { turns: [ANSWER], check: findsLastPiece });
    const text = `${LOG} ${HARMFUL}`;
    const request = { messages: [person(text)] };

    await assert.rejects(ask(world, request), BLOCKED);
    await assert.rejects(ask(world, request), BLOCKED);
    await assert.rejects(world.ctx.ai.image({ prompt: text }), BLOCKED);
    assert.strictEqual(await world.ctx.ai.isHarmful(text), true);

    assert.deepStrictEqual(world.requests, []);
    const [first, ...later] = held(world.checks).texts;
    assert.deepStrictEqual(later, [first, first, first], 'each time the whole text is asked about');
  });

  test('is not asked about again once it was found harmless', async (t) => {
    const world = ownAi(t, { turns: [ANSWER, ANSWER] });
    const request = { messages: [person(LOG)] };

    await ask(world, request);
    await ask(world, request);

    assert.deepStrictEqual([world.checks.length, world.requests.length], [1, 2]);
  });

  test('keeps an emoji at a cut whole in one piece, and no piece holds half of one', async (t) => {
    const world = ownAi(t, { turns: [ANSWER] });
    // Each is two characters long: the second piece begins inside the boat, and the first one ends inside the bird
    const text = `${LOG.slice(0, 2799)}🛥${LOG.slice(2799, 2997)}🐦${LOG.slice(2997, 6000)}`;

    await ask(world, { messages: [person(text)] });

    const pieces = world.checks[0].body.input;
    assert.ok(pieces.length > 1, 'the text went as one');
    assert.deepStrictEqual(pieces.filter((piece) => !piece.isWellFormed()), []);
    for (const emoji of ['🛥', '🐦']) assert.ok(pieces.some((piece) => piece.includes(emoji)), `${emoji} is whole in no piece`);
  });
});
