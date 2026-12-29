/**
 * The account page's CONNECT button while the browser is leaving.
 *
 * The connect path never resolves: the form stays `submitting` until the page unloads.
 * FormManager reads a resolved submit callback as success and flips the form back to
 * `ready`, and navigation is asynchronous, so a resolved one would put a clickable
 * Connect back before the provider's page appears.
 *
 * The real section and the real FormManager run over the real card in a page, since
 * what is pinned is the submit handler and the state machine together. The provider's
 * address is a dead one, so the page stays where the assertions can read it.
 */
const assert = require('node:assert/strict');
const { describe, test, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { connectionsPage } = require('../../../lib/account-page.js');

const PROVIDER = 'twitch';
const AUTHORIZE_URL = 'https://id.twitch.tv/oauth2/authorize';
const CONNECTIONS_CONFIG = {
  [PROVIDER]: { enabled: true, name: 'Twitch', logo: 'twitch', description: 'Connect your Twitch account' },
};

/** The account page with one provider to connect, and the form as a visitor sees it. */
async function bootConnections(t) {
  const { call, requests } = await connectionsPage(CONNECTIONS_CONFIG, {
    routes: {
      'GET /omega/user/connections/authorize': { json: { url: `${AUTHORIZE_URL}?x=1` } },
      [AUTHORIZE_URL]: { abort: true },
    },
  });

  const form = () => call((modules, id) => {
    const $form = document.getElementById(`connection-form-${id}`);
    const $connect = $form.querySelector('button[data-action="connect"]');
    return { state: $form.dataset.formState, disabled: $connect.disabled, label: $connect.textContent.trim() };
  }, PROVIDER);

  // The form arms itself behind the client's dom ready promise
  await t.waitFor(async () => assert.deepStrictEqual(await form(), { state: 'ready', disabled: false, label: 'Connect' }, 'the card starts with a clickable Connect'), { timeout: SPAWN_TIMEOUT });

  /** The visitor clicks Connect, and the page sets off for the provider. */
  const connect = async () => {
    await call((modules, id) => { document.querySelector(`#connection-form-${id} button[data-action="connect"]`).click(); }, PROVIDER);
    await t.waitFor(() => assert.deepStrictEqual(requests(AUTHORIZE_URL).map(({ query }) => query), [{ x: '1' }], 'the click sent the visitor to the provider'), { timeout: SPAWN_TIMEOUT });
  };

  return { call, form, connect };
}

describe('connections-connect-state', () => {
  test('the Connect button stays disabled while the browser is leaving for the provider', async (t) => {
    const { form, connect } = await bootConnections(t);

    await connect();

    assert.deepStrictEqual(await form(), { state: 'submitting', disabled: true, label: 'Connecting...' }, 'the form is still submitting, because the page is on its way out: the button cannot be clicked a second time, and it still says what is happening');
  });

  test('the back button lands on a usable form', async (t) => {
    const { call, form, connect } = await bootConnections(t);

    await connect();
    // Chrome keeps no page in its back-forward cache while a driver is attached,
    // so the event it would restore the page with is fired by hand.
    await call(() => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });

    assert.deepStrictEqual(await form(), { state: 'ready', disabled: false, label: 'Connect' }, 'a page restored from the back-forward cache resets the form FormManager left submitting: clickable again, and it says Connect again');
  });
});
