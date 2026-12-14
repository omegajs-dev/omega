// runInApp: the engine an app runs an inApp fn with. Each case evaluates the one
// payload text in a fresh vm realm, as a page or a worker would, and reads the
// event lines the app emits.

const assert = require('node:assert/strict');
const { describe, test, parseEventLine } = require('@omega.js/devkit/test');
const { runInRealm } = require('../../_in-app/vm-realm.js');

/**
 * Run <fn> in a fresh realm and parse each line it emits.
 * @param {Function} fn - the inApp fn
 * @param {object} [handed] - the layer's helpers
 * @returns {Promise<object[]>} The events, in emit order.
 */
async function eventsOf(fn, handed) {
  const lines = [];
  await runInRealm({ source: fn.toString(), handed, emit: (line) => lines.push(line) });
  return lines.map(parseEventLine);
}

// An event with its timing checked and dropped, so the rest compares whole.
function untimed({ durationMs, ...event }) {
  assert.equal(typeof durationMs, 'number', `durationMs of ${event.name}`);
  return event;
}

describe('runInApp', () => {
  test('emits one event per case, in order, each passed case carrying its value', async () => {
    const events = await eventsOf(({ test }) => {
      test('counts', () => 3);
      test('awaits', async () => {
        await Promise.resolve();
        return { list: [1, 'two', null], nested: { ok: true } };
      });
      test('returns nothing', () => {});
    });

    assert.deepEqual(events.map(untimed), [
      { id: '0', name: 'counts', status: 'passed', value: 3 },
      { id: '1', name: 'awaits', status: 'passed', value: { list: [1, 'two', null], nested: { ok: true } } },
      { id: '2', name: 'returns nothing', status: 'passed' },
    ]);
  });

  test('a run that throws reports failed with its message, and the next case still runs', async () => {
    const [broke, after] = await eventsOf(({ test }) => {
      test('breaks', () => { throw new Error('the run broke'); });
      test('runs after', () => 'ran');
    });

    assert.equal(broke.status, 'failed');
    assert.equal(broke.error.message, 'the run broke');
    assert.equal(after.status, 'passed');
    assert.equal(after.value, 'ran');
  });

  test('t.skip reports skipped with its reason', async () => {
    const [skipped] = await eventsOf(({ test }) => {
      test('waits on a card', (t) => t.skip('no card on file'));
    });

    assert.deepEqual(untimed(skipped), { id: '0', name: 'waits on a card', status: 'skipped', reason: 'no card on file' });
  });

  test('under steps(), a failed step skips every later step with the reason', async () => {
    const handed = { ran: [] };
    const events = await eventsOf(({ test, steps, ran }) => {
      const step = steps();
      test('first', step(() => { ran.push('first'); }));
      test('second', step(() => {
        ran.push('second');
        throw new Error('the second step broke');
      }));
      test('third', step(() => { ran.push('third'); }));
    }, handed);

    assert.deepEqual(events.map(({ status }) => status), ['passed', 'failed', 'skipped']);
    assert.equal(events[1].error.message, 'the second step broke');
    assert.equal(events[2].reason, 'an earlier step failed');
    assert.deepEqual(handed.ran, ['first', 'second']);
  });

  test('a failed before fails every case with its error', async () => {
    const events = await eventsOf(({ test, before }) => {
      before(() => { throw new Error('the app would not open'); });
      test('one', () => 1);
      test('two', () => 2);
    });

    assert.deepEqual(events.map(({ name, status, error }) => ({ name, status, message: error.message })), [
      { name: 'one', status: 'failed', message: 'the app would not open' },
      { name: 'two', status: 'failed', message: 'the app would not open' },
    ]);
  });

  test('a failed after rejects the run, after its cases reported', async () => {
    const lines = [];
    const fn = ({ test, after }) => {
      after(() => { throw new Error('the app would not close'); });
      test('one', () => 1);
    };

    await assert.rejects(runInRealm({ source: fn.toString(), emit: (line) => lines.push(line) }), /the app would not close/);
    assert.deepEqual(lines.map(parseEventLine).map(({ name, status }) => ({ name, status })), [{ name: 'one', status: 'passed' }]);
  });

  test('a return holding a function, a Map or a class instance fails naming its path', async () => {
    const [fn, map, instance] = await eventsOf(({ test }) => {
      class Thing {}
      test('returns a function', () => ({ outer: { handler() {} } }));
      test('returns a Map', () => ({ store: { cache: new Map() } }));
      test('returns a class instance', () => ({ when: { thing: new Thing() } }));
    });

    assert.equal(fn.status, 'failed');
    assert.match(fn.error.message, /outer\.handler/);
    assert.equal(map.status, 'failed');
    assert.match(map.error.message, /store\.cache/);
    assert.equal(instance.status, 'failed');
    assert.match(instance.error.message, /when\.thing/);
  });

  test('a return holding a cycle fails naming the path that closes it', async () => {
    const [cycle] = await eventsOf(({ test }) => {
      test('returns a cycle', () => {
        const node = { name: 'root' };
        node.self = node;
        return { node };
      });
    });

    assert.equal(cycle.status, 'failed');
    assert.equal(cycle.error.message, 'the case returned a value that is not plain JSON: value.node.self is a cycle');
  });

  test('a return holding NaN, Infinity or an undefined array entry fails naming its path, as JSON would write null', async () => {
    const [nan, infinity, hole] = await eventsOf(({ test }) => {
      test('returns NaN', () => ({ ratio: { of: NaN } }));
      test('returns Infinity', () => ({ limits: [1, -Infinity] }));
      test('returns an undefined entry', () => ({ list: ['a', undefined] }));
    });

    assert.deepEqual([nan, infinity, hole].map(({ status, error }) => [status, error.message]), [
      ['failed', 'the case returned a value that is not plain JSON: value.ratio.of is NaN, which JSON writes as null'],
      ['failed', 'the case returned a value that is not plain JSON: value.limits[1] is -Infinity, which JSON writes as null'],
      ['failed', 'the case returned a value that is not plain JSON: value.list[1] is undefined, which JSON writes as null'],
    ]);
  });

  test('a case past its own timeout fails naming the limit, aborts its signal, and the next case still runs', async () => {
    const handed = { aborted: [] };
    const [slow, next] = await eventsOf(({ test, aborted }) => {
      test('never settles', { timeout: 50 }, (t) => {
        t.signal.addEventListener('abort', () => aborted.push('aborted'));
        return new Promise(() => {});
      });
      test('runs after', () => 'ran');
    }, handed);

    assert.equal(slow.status, 'failed');
    assert.equal(slow.error.message, 'case timed out after 50ms');
    assert.deepEqual(handed.aborted, ['aborted']);
    assert.equal(next.status, 'passed');
    assert.equal(next.value, 'ran');
  });

  test('t.after functions run in order once the case settles, and the first error fails the case', async () => {
    const handed = { ran: [] };
    const [clean, broken, both] = await eventsOf(({ test, ran }) => {
      test('cleans up', (t) => {
        t.after(() => ran.push('first cleanup'));
        t.after(async () => ran.push('second cleanup'));
        return 'done';
      });
      test('cleanup breaks', (t) => {
        t.after(() => { throw new Error('the cleanup broke'); });
        t.after(() => ran.push('after the break'));
        return 'done';
      });
      test('run and cleanup both break', (t) => {
        t.after(() => { throw new Error('the cleanup broke too'); });
        throw new Error('the run broke');
      });
    }, handed);

    assert.deepEqual(untimed(clean), { id: '0', name: 'cleans up', status: 'passed', value: 'done' });
    assert.deepEqual(handed.ran, ['first cleanup', 'second cleanup', 'after the break']);
    assert.equal(broken.status, 'failed');
    assert.equal(broken.error.message, 'the cleanup broke');
    assert.equal(both.status, 'failed');
    assert.equal(both.error.message, 'the run broke');
  });

  test('waitFor polls past a falsy return and a throw alike, resolving the first truthy value', async () => {
    const [waited] = await eventsOf(({ test, waitFor }) => {
      test('waits', async () => {
        const answers = [false, 0, null, 'ready'];
        let calls = 0;
        const value = await waitFor(() => {
          calls += 1;
          if (calls === 2) throw new Error('not ready');
          return answers[calls - 1];
        }, { interval: 1 });
        return { value, calls };
      });
    });

    assert.deepEqual(waited.value, { value: 'ready', calls: 4 });
  });

  test('waitFor with { timeout } gives up at that limit, naming it', async () => {
    const [waited] = await eventsOf(({ test, waitFor }) => {
      test('never ready', () => waitFor(() => false, { timeout: 50, interval: 10 }));
    });

    assert.equal(waited.status, 'failed');
    assert.equal(waited.error.message, 'waitFor timed out after 50ms');
  });

  test('waitFor with { interval } pauses that long between polls', async () => {
    const [waited] = await eventsOf(({ test, waitFor }) => {
      test('polls slowly', async () => {
        // The app's own timer, recording each pause it is asked for and ending it at once.
        const pauses = [];
        const native = globalThis.setTimeout;
        globalThis.setTimeout = (fn, ms) => {
          pauses.push(ms);
          return native(fn, 0);
        };
        let calls = 0;
        await waitFor(() => { calls += 1; return calls === 3; }, { timeout: Infinity, interval: 300 });
        return { calls, pauses };
      });
    });

    assert.deepEqual(waited.value, { calls: 3, pauses: [300, 300] });
  });

  test('thrownBy answers the message a call throws, null when it returns, and a thrown non-error as text', async () => {
    const [thrown] = await eventsOf(({ test, thrownBy }) => {
      test('throws', () => ({
        message: thrownBy(() => { throw new Error('no card on file'); }),
        returned: thrownBy(() => 'paid'),
        text: thrownBy(() => { throw 'declined'; }),
      }));
    });

    assert.deepEqual(thrown.value, { message: 'no card on file', returned: null, text: 'declined' });
  });

  test('thrownBy on an async call answers a promise of the message it rejects with, null when it resolves', async () => {
    const [thrown] = await eventsOf(({ test, thrownBy }) => {
      test('rejects', async () => ({
        message: await thrownBy(async () => { throw new Error('the charge failed'); }),
        resolved: await thrownBy(async () => 'paid'),
      }));
    });

    assert.deepEqual(thrown.value, { message: 'the charge failed', resolved: null });
  });

  test('ids are the case indexes, and each event carries its case name', async () => {
    const events = await eventsOf(({ test }) => {
      test('alpha', () => {});
      test('alpha', () => {});
      test('omega', () => {});
    });

    assert.deepEqual(events.map(({ id, name }) => ({ id, name })), [
      { id: '0', name: 'alpha' },
      { id: '1', name: 'alpha' },
      { id: '2', name: 'omega' },
    ]);
  });
});
