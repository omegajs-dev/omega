/**
 * The chat widget hears who is on the page, whenever it has loaded: whoever is there by then, and
 * each change after that.
 *
 * The person is signed in for real on emulators of the suite's own. The widget is the case's, since
 * the real one opens a chat in a cloud, and it loads when the case says so.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, needs } = require('../lib/door.js');
const { startFirebase, AUTH_MODULES: modules } = require('../lib/emulator.js');

// Its module is one a page waits on: `import()` settles once `window.loadChat()` is called
const WIDGET = `
  class Chatsy {
    constructor() { window.told = []; }
    setUser(person) { window.told.push(person && { id: person.id, email: person.email }); }
  }
  export function then(resolve) { window.loadChat = () => resolve({ default: Chatsy }); }
`;

const CHAT = { inbound: { chat: { providers: { chatsy: { enabled: true, agentId: 'agent-1' } } } } };

describe('chat', { skip: needs('firebase', 'java') }, () => {
  let firebase;

  before(async () => { firebase = await startFirebase('chat'); });
  after(() => firebase?.stop());

  /** A page with the chat on, its widget still on its way, and an account of the case's own. */
  async function chatPage() {
    const account = await firebase.account();
    const { call } = await firebase.page({ modules, config: { ...firebase.config, ...CHAT }, stubs: { chatsy: WIDGET } });
    return { call, account, person: { id: account.uid, email: account.email } };
  }

  test('a widget that has loaded only after somebody has signed in is told of that person', async () => {
    const { call, account, person } = await chatPage();
    const told = await call(async ({ omega, auth }, given) => {
      await auth.signIn(omega, given);
      window.loadChat();
      await auth.until(() => window.told);
      await auth.turn();
      return window.told;
    }, account);

    assert.deepStrictEqual(told, [person]);
  });

  test('a widget that is there is told of the person who signs in, and of nobody once they have signed out', async () => {
    const { call, account, person } = await chatPage();
    const told = await call(async ({ omega, auth }, given) => {
      window.loadChat();
      await auth.until(() => window.told);
      await omega.auth.settled;
      await auth.turn();
      window.told.length = 0;

      await auth.signIn(omega, given);
      await omega.auth.signOut();
      await auth.until(() => !omega.auth.user.authenticated);
      await auth.turn();
      return window.told;
    }, account);

    assert.deepStrictEqual(told, [person, null]);
  });
});
