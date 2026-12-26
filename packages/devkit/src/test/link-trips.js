/**
 * link-trips: the trips a link makes into an app, one list for every target, and
 * `playLinkTrip(trip, app)`, which plays one and checks what the routes heard. `app` is
 * a target's own road:
 *   link(route)  this app's address of a route
 *   foreign      two addresses the same routes would fit, of another app or another host
 *   own          a route omega itself answers: `on`, its pattern, and `to`, a link of it
 *   play(steps)  sends the links and answers `{ heard, lines, shown }`: each route that ran as
 *                `{ by, url, source }`, omega's own by `omega`, the app's log lines, and the
 *                terminal's where the app has one
 * A trip that says `waits` needs an app that keeps a link no route takes.
 */

const assert = require('node:assert/strict');

// A route of the brand's that takes `user/<anything>`.
const USER = { name: 'user', on: 'user/:id' };

/**
 * Each trip: `routes`, added before the app starts; `late`, batches added after it, the
 * first at once, where a brand adds its own (the `.then()` of `initialize()`), each other one
 * when the batch before it has settled; `links`, sent `before` the app calls `initialize()`,
 * `during` its start or `after` it; and what is `heard`, in order.
 */
const LINK_TRIPS = [
  {
    name: 'a link that arrives before the app calls initialize() reaches its route once',
    routes: [USER],
    links: [{ at: 'before', to: 'user/1' }],
    heard: [{ by: 'user', to: 'user/1' }],
  },
  {
    name: 'a link that arrives during the start reaches its route once',
    routes: [USER],
    links: [{ at: 'during', to: 'user/1' }],
    heard: [{ by: 'user', to: 'user/1' }],
  },
  {
    name: 'a link that arrives at a ready app reaches its route',
    routes: [USER],
    links: [{ at: 'after', to: 'user/1' }],
    heard: [{ by: 'user', to: 'user/1' }],
  },
  {
    name: 'three links, one before, one during and one after the start, reach their route in that order',
    routes: [USER],
    links: [{ at: 'before', to: 'user/1' }, { at: 'during', to: 'user/2' }, { at: 'after', to: 'user/3' }],
    heard: [{ by: 'user', to: 'user/1' }, { by: 'user', to: 'user/2' }, { by: 'user', to: 'user/3' }],
  },
  {
    name: 'a link of another app or of another host reaches no route, not even *',
    routes: [USER, { name: 'any', on: '*' }],
    links: [{ at: 'before', foreign: 0 }, { at: 'after', foreign: 1 }, { at: 'after', to: 'user/1' }],
    heard: [{ by: 'user', to: 'user/1' }],
  },
  {
    name: 'the brand\'s route runs before omega\'s own for the same link',
    routes: [{ name: 'brand', own: true }],
    links: [{ at: 'after', own: true }],
    heard: [{ by: 'brand', own: true }, { by: 'omega' }],
  },
  {
    name: 'a brand\'s route that sets ctx.handled keeps omega\'s own from running',
    routes: [{ name: 'brand', own: true, does: 'handles' }],
    links: [{ at: 'after', own: true }],
    heard: [{ by: 'brand', own: true }],
  },
  {
    name: 'the next handler still runs after one that throws',
    routes: [{ ...USER, name: 'first', does: 'throws' }, { ...USER, name: 'second' }],
    links: [{ at: 'after', to: 'user/1' }],
    heard: [{ by: 'first', to: 'user/1' }, { by: 'second', to: 'user/1' }],
  },
  {
    name: 'ctx.source is cold-start for a link before the app is ready and warm-start for one after',
    routes: [USER],
    links: [{ at: 'before', to: 'user/1' }, { at: 'after', to: 'user/2' }],
    heard: [{ by: 'user', to: 'user/1' }, { by: 'user', to: 'user/2' }],
    sources: ['cold-start', 'warm-start'],
  },
  {
    name: 'a link that opened the app goes to the brand\'s route for one of omega\'s own, added as the app has started, and ctx.handled keeps omega\'s from running',
    late: [[{ name: 'brand', own: true, does: 'handles' }]],
    links: [{ at: 'before', own: true }],
    heard: [{ by: 'brand', own: true }],
  },
  {
    name: 'a link that opened the app reaches a route the app adds some time after it has started',
    waits: true,
    late: [[], [USER]],
    links: [{ at: 'before', to: 'user/1' }],
    heard: [{ by: 'user', to: 'user/1' }],
  },
  {
    name: 'a waiting link goes to the route that fits it, not to a * added before that route',
    waits: true,
    late: [[{ name: 'other', on: 'other/page' }, { name: 'any', on: '*' }, USER]],
    links: [{ at: 'before', to: 'user/1' }],
    heard: [{ by: 'user', to: 'user/1' }],
  },
  {
    name: 'a waiting link that a route has taken is not handed to a second route added later',
    waits: true,
    late: [[{ ...USER, name: 'first' }], [{ ...USER, name: 'second' }]],
    links: [{ at: 'before', to: 'user/1' }],
    heard: [{ by: 'first', to: 'user/1' }],
  },
  {
    name: 'one line in the log says that a link no route takes waits, and no line holds what follows its ?',
    waits: true,
    links: [{ at: 'before', to: 'user/1?token=secret-1' }],
    heard: [],
    waiting: { names: 'user/1', hides: 'secret-1' },
  },
];

/**
 * Play one trip on a target's road and check it.
 * @param {object} trip - One of LINK_TRIPS.
 * @param {{link: Function, foreign: string[], own: {on: string, to: string}, play: Function}} app - The target's road.
 * @returns {Promise<void>}
 */
async function playLinkTrip(trip, app) {
  const { routes = [], late = [], links, heard: expected, sources, waiting } = trip;
  // An address by what the trip says of it; omega's own route is heard by its name alone.
  const address = ({ to, own, foreign }) => {
    if (foreign !== undefined) return app.foreign[foreign];
    if (own) return app.link(app.own.to);
    return to === undefined ? undefined : app.link(to);
  };
  const route = ({ name, on, own, does }) => ({ name, on: own ? app.own.on : on, does });

  const { heard, lines, shown = [] } = await app.play({
    routes: routes.map(route),
    late: late.map((batch) => batch.map(route)),
    links: links.map((link) => ({ at: link.at, url: address(link) })),
  });

  assert.deepStrictEqual(
    heard.map(({ by, url }) => ({ by, url })),
    expected.map((item) => ({ by: item.by, url: address(item) })),
    'the routes that ran, in order, and the link each was handed',
  );
  if (sources) assert.deepStrictEqual(heard.map(({ source }) => source), sources, 'ctx.source of each');
  if (waiting) {
    const said = lines.filter((line) => line.includes(waiting.names) && /\bwait/i.test(line));
    assert.strictEqual(said.length, 1, `one line says that the link waits: ${JSON.stringify(said)}`);
    assert.deepStrictEqual([...lines, ...shown].filter((line) => line.includes(waiting.hides)), [], 'no line holds what follows the ?');
  }
}

module.exports = { LINK_TRIPS, playLinkTrip };
