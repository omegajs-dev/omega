/**
 * events: the one envelope an in-app case event travels in (one stdout or
 * console line), `reportEvery`, which settles a whole row with one outcome
 * when its driver cannot run it, and the tracker every app driver reads its
 * events through.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const { normalizeSpec } = require('../../src/test/run-case.js');
const { eventLine, parseEventLine, reportEvery, createEventTracker } = require('../../src/test/events.js');

const FILE = '/fixtures/events-subject.test.js';
const EVENT = { id: `${FILE}#0`, name: 'first case', status: 'pass', durationMs: 3 };
const MALFORMED = '__OMEGA_TEST__{"id":"a#0", "status"';

// Two normalized cases, so the reported events must drop every key but the event's own.
const CASES = normalizeSpec({
  type: 'group',
  tests: [
    { name: 'first case', timeout: 2000, run: (ctx) => ctx.expect(1).toBe(1) },
    { name: 'second case', run: (ctx) => ctx.expect(2).toBe(2) },
  ],
}, { file: FILE }).cases;

async function reported(outcome) {
  const events = [];
  await reportEvery(CASES, (event) => events.push(event), outcome);
  return events;
}

// A tracker over CASES that has read the first case's event.
function trackFirst() {
  const events = [];
  const tracker = createEventTracker((event) => events.push(event));
  tracker.onEvent(parseEventLine(eventLine(EVENT)));
  return { events, tracker };
}

describe('events: the one envelope and a whole-row report', () => {
  test('case-179 eventLine is the prefix plus the JSON, and parseEventLine reads it back', () => {
    const line = '__OMEGA_TEST__{"id":"/fixtures/events-subject.test.js#0","name":"first case","status":"pass","durationMs":3}';
    expect(eventLine(EVENT)).toBe(line);
    expect(parseEventLine(line)).toStrictEqual(EVENT);
  });

  test('case-179 parseEventLine is null for a line without the prefix', () => {
    expect(parseEventLine('')).toBeNull();
    expect(parseEventLine('[main] window ready')).toBeNull();
    expect(parseEventLine('{"id":"a#0","status":"pass"}')).toBeNull();
  });

  test('case-179 a prefixed line whose rest is not JSON parses to a failed event with no id', () => {
    const parsed = parseEventLine(MALFORMED);
    expect(parsed.id).toBeNull();
    expect(parsed.status).toBe('fail');
    expect(parsed.error.message).toBeTypeOf('string');
  });

  test('case-180 a skip outcome reports every case skipped with the reason, in order', async () => {
    expect(await reported({ status: 'skip', reason: 'no Electron' })).toStrictEqual([
      { id: `${FILE}#0`, name: 'first case', status: 'skip', durationMs: 0, reason: 'no Electron' },
      { id: `${FILE}#1`, name: 'second case', status: 'skip', durationMs: 0, reason: 'no Electron' },
    ]);
  });

  test('case-180 a fail outcome reports every case failed with the error as plain data, in order', async () => {
    const error = new Error('boom');
    const plain = { name: 'Error', message: 'boom', stack: error.stack };
    expect(await reported({ status: 'fail', error })).toStrictEqual([
      { id: `${FILE}#0`, name: 'first case', status: 'fail', durationMs: 0, error: plain },
      { id: `${FILE}#1`, name: 'second case', status: 'fail', durationMs: 0, error: plain },
    ]);
  });

  test('a malformed line read by parseEventLine fails every case through reportEvery with its parse message and stack', async () => {
    const parsed = parseEventLine(MALFORMED);
    const events = await reported({ status: 'fail', error: parsed.error });

    expect(events.map((event) => event.id)).toStrictEqual([`${FILE}#0`, `${FILE}#1`]);
    for (const event of events) {
      expect(event.error.message).toContain('a malformed test event line');
      expect(event.error).toStrictEqual(parsed.error);
    }
  });

  test('the tracker reports each event by id and counts it, and keeps a malformed line out of the report', () => {
    const { events, tracker } = trackFirst();
    tracker.onEvent(parseEventLine(MALFORMED));

    expect(events).toStrictEqual([EVENT]);
    expect([...tracker.reported]).toStrictEqual([`${FILE}#0`]);
  });

  test('the tracker settles the unreported cases with the kept malformed error, the reported ones untouched', () => {
    const { events, tracker } = trackFirst();
    const malformed = parseEventLine(MALFORMED);
    tracker.onEvent(malformed);
    tracker.onEvent(parseEventLine('__OMEGA_TEST__not json either'));
    tracker.settle(CASES);

    expect(events).toStrictEqual([
      EVENT,
      { id: `${FILE}#1`, name: 'second case', status: 'fail', durationMs: 0, error: malformed.error },
    ]);
  });

  test('the tracker settles the unreported cases with a driver error first, and leaves them unreported with neither', () => {
    const quiet = trackFirst();
    quiet.tracker.settle(CASES);
    expect(quiet.events).toStrictEqual([EVENT]);

    const { events, tracker } = trackFirst();
    tracker.onEvent(parseEventLine(MALFORMED));
    const error = new Error('the page crashed');
    tracker.settle(CASES, error);
    expect(events).toStrictEqual([
      EVENT,
      { id: `${FILE}#1`, name: 'second case', status: 'fail', durationMs: 0, error: { name: 'Error', message: 'the page crashed', stack: error.stack } },
    ]);
  });
});
