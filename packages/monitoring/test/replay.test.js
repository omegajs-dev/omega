/**
 * What a recorded visit holds: a real page, the real SDK, and all of it that is sent. A
 * recording shows the layout, the clicks and which page it was, and nothing a person
 * wrote, is called, was sent or signs in with.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, BROWSER, SDK, DSN } = require('./lib/door.js');

const ENVELOPE = 'https://o1.ingest.sentry.io/api/1/envelope/';
const EVERY_VISIT = { dsn: DSN, tracesSampleRate: 0, replaysSessionSampleRate: 1, replaysOnErrorSampleRate: 1 };

// How far the page's clock is moved: once is past the 5 seconds under which Sentry sends nothing, twice past
// the 7 after a click that changed nothing, which it notes once more with the page's address
const WAIT = 6000;

// What rrweb, the recorder inside the SDK, calls its first picture and a line the SDK added of its own
const FULL_PICTURE = 2;
const LINE = 5;

const PICTURE = { headers: { 'content-type': 'image/svg+xml' }, body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' };

/** Every element the recording shows, those that came while it ran included. */
function elementsOf(events) {
  const within = (node) => [node, ...(node.childNodes ?? []).flatMap(within)];
  return events
    .flatMap(({ type, data }) => [...(type === FULL_PICTURE ? [data.node] : []), ...(data.adds ?? []).map(({ node }) => node)])
    .flatMap(within);
}

const textOf = (node) => (node.textContent ?? '') + (node.childNodes ?? []).map(textOf).join('');

/**
 * Record one visit whole.
 * @param {object} options - What `casePage` takes, and:
 * @param {(page: object) => Promise<void>} [options.arrive] - The way the visitor comes to the page, before anything runs there.
 * @param {(opened: object) => Promise<void>} [options.during] - What happens while it records.
 * @param {(opened: object) => Promise<void>} [options.end] - What ends it once its first part was sent; none sends all of it.
 * @returns {Promise<{sent: string, parts: object[], lines: object[], shown: (name: string) => object}>} All that was
 *   sent, as text; each part's own event beside what it recorded; the SDK's own lines; and the element of a class as shown.
 */
async function recorded({ arrive, during, end, ...options }) {
  const opened = await casePage(options);
  const { load, call, clock, page, requests } = opened;
  if (arrive) await arrive(page);
  await load({ monitoring: BROWSER, sentry: SDK });
  await call(({ monitoring, sentry }, config) => {
    // Neither this driven browser nor a recording packed by a worker is what a case can read
    Object.defineProperty(navigator, 'webdriver', { value: false });
    delete window.Worker;
    sentry.init(monitoring.buildInitOptions({ Sentry: sentry, config, environment: 'production' }));
    // Sentry takes one recorder a page, whoever hands it over
    if (!sentry.getReplay()) monitoring.createRecorder({ Sentry: sentry, config }).forEach((integration) => sentry.addIntegration(integration));
  }, EVERY_VISIT);
  if (during) await during(opened);

  const flush = () => call(({ sentry }) => sentry.getReplay().flush());
  await clock.pause();
  await clock.advance(WAIT);
  await flush();
  if (end) await end(opened);
  else {
    await clock.advance(WAIT);
    await flush();
  }

  const bodies = requests(ENVELOPE).map(({ body }) => body).filter((body) => body.includes('"type":"replay_recording"'));
  assert.notStrictEqual(bodies.length, 0, 'the visit was recorded');
  // The third line of each is the part's own event, and the one that holds a list what it recorded
  const parts = bodies.map((body) => body.split('\n')).map((held) => ({
    event: JSON.parse(held[2]),
    recorded: JSON.parse(held.find((line) => line.startsWith('['))),
  }));
  const events = parts.flatMap((part) => part.recorded);

  return {
    sent: bodies.join('\n'),
    parts,
    lines: events.filter(({ type }) => type === LINE).map(({ data }) => data.payload),
    shown: (name) => elementsOf(events).find(({ attributes }) => attributes?.class === name),
  };
}

/** Which of <words> can be read in what was sent. */
const readable = (sent, words) => words.filter((word) => sent.includes(word));

/** A text with each digit, capital and small letter told by its kind alone. */
const shape = (text) => text.replace(/\d/g, '9').replace(/[A-Z]/g, 'A').replace(/[a-z]/g, 'a');

describe('replay', () => {
  for (const [named, texts] of [
    ['a heading, a name, an address, a chat message and a button', [
      ['h1', 'Welcome back to the workshop', 'Aaaaaaa aaaa aa aaa aaaaaaaa', 'workshop'],
      ['p', 'Ada Lovelace', 'Aaa Aaaaaaaa', 'Lovelace'],
      ['p', '12 Analytical Row, London', '99 Aaaaaaaaaa Aaa, Aaaaaa', 'Analytical'],
      ['p', 'Could you send the parcel on Monday?', 'Aaaaa aaa aaaa aaa aaaaaa aa Aaaaaa?', 'parcel'],
      ['button', 'Publish changes', 'Aaaaaaa aaaaaaa', 'Publish'],
    ]],
    ['Chinese, letters with accents and a price', [
      ['p', '你好世界 订单', 'aaaa aa', '你好'],
      ['p', 'Zoë Müller à Genève', 'Aaa Aaaaaa a Aaaaaa', 'Genève'],
      ['p', '€1,299.50', '€9,999.99', '1,299.50'],
    ]],
  ]) {
    test(`a recording shows random letters for ${named}, each as long as it was`, async () => {
      const html = texts.map(([tag, text], index) => `<${tag} class="text-${index}">${text}</${tag}>`).join('');
      const { sent, shown } = await recorded({ html });

      assert.deepStrictEqual({
        readable: readable(sent, texts.map(([, , , word]) => word)),
        shapes: texts.map((text, index) => shape(textOf(shown(`text-${index}`)))),
      }, { readable: [], shapes: texts.map(([, , expected]) => expected) });
    });
  }

  test('nothing typed into a field, a text area or an editable part is in it, nor a choice in a list', async () => {
    const { sent } = await recorded({
      html: `<input class="field"><textarea class="area"></textarea><div class="editable" contenteditable style="height: 20px"></div>
        <select class="list"><option value="">Pick one</option><option value="cancel-my-plan">Discontinue</option></select>`,
      during: async ({ page }) => {
        await page.type('.field', 'Kingfisher');
        await page.type('.area', 'Marmalade');
        await page.type('.editable', 'Butterscotch');
        await page.select('.list', 'cancel-my-plan');
      },
    });
    assert.deepStrictEqual(readable(sent, ['Kingfisher', 'Marmalade', 'Butterscotch', 'cancel-my-plan', 'Discontinue']), []);
  });

  test('a picture and a video are empty boxes of their size, a picture that comes later too, and no address of theirs is in it', async () => {
    const { sent, shown } = await recorded({
      html: `<img class="portrait" src="/ada-portrait.svg" style="width: 120px; height: 80px">
        <video class="film" src="/ada-film.mp4" style="width: 160px; height: 90px"></video>`,
      routes: { '/ada-portrait.svg': PICTURE, '/grace-portrait.svg': PICTURE, '/ada-film.mp4': { status: 404 } },
      during: ({ call }) => call(async () => {
        const $later = Object.assign(document.createElement('img'), { className: 'later', src: '/grace-portrait.svg' });
        $later.style.cssText = 'width: 60px; height: 40px';
        document.body.append($later);
        await $later.decode();
      }),
    });

    const box = (name) => {
      const { attributes, childNodes } = shown(name);
      return { ...attributes, holds: childNodes.length };
    };
    assert.deepStrictEqual({
      readable: readable(sent, ['ada-portrait', 'ada-film', 'grace-portrait']),
      boxes: ['portrait', 'film', 'later'].map(box),
    }, {
      readable: [],
      boxes: [
        { class: 'portrait', rr_width: '120px', rr_height: '80px', holds: 0 },
        { class: 'film', rr_width: '160px', rr_height: '90px', holds: 0 },
        { class: 'later', rr_width: '60px', rr_height: '40px', holds: 0 },
      ],
    });
  });

  test('a call of the page\'s own is in it, without what follows the question mark', async () => {
    const { sent } = await recorded({
      html: '<p>Account</p>',
      routes: { '/omega/user': { json: {} } },
      during: ({ call }) => call(async () => { await fetch('/omega/user?email=ada@brand.test'); }),
    });
    assert.deepStrictEqual(readable(sent, ['/omega/user', 'ada@brand.test']), ['/omega/user']);
  });

  for (const [mark, html, words, expected] of [
    [
      'data-sentry-unmask shows the text of its part, and neither a field in it nor a value omega wrote there',
      '<section data-sentry-unmask><h2>Pricing</h2><input value="Kingfisher"><p data-omega-bind="auth.user.displayName">Lovelace</p></section>',
      ['Pricing', 'Kingfisher', 'Lovelace'],
      ['Pricing'],
    ],
    [
      'data-sentry-mask hides a text again inside such a part',
      '<section data-sentry-unmask><h2>Pricing</h2><p data-sentry-mask>Lovelace</p></section>',
      ['Pricing', 'Lovelace'],
      ['Pricing'],
    ],
    [
      'data-sentry-unblock shows its picture',
      '<img src="/logo.svg" data-sentry-unblock>',
      ['/logo.svg'],
      ['/logo.svg'],
    ],
    [
      'data-sentry-block keeps its whole part out',
      '<section data-sentry-unmask><h2>Pricing</h2><div data-sentry-block><p title="Analytical">Lovelace</p></div></section>',
      ['Pricing', 'Analytical', 'Lovelace'],
      ['Pricing'],
    ],
  ]) {
    test(mark, async () => {
      const { sent } = await recorded({ html, routes: { '/logo.svg': PICTURE } });
      assert.deepStrictEqual(readable(sent, words), expected);
    });
  }

  test('a click is in it, and no label, tooltip or description of what was clicked', async () => {
    const { sent, lines } = await recorded({
      html: `<button class="open" aria-label="Open the chat with Ada" data-bs-original-title="Last seen on Monday">1</button>
        <button class="more" title="Written in Florence">2</button>
        <img class="face" alt="Portrait of Grace" src="/face.svg" style="width: 20px; height: 20px">`,
      routes: { '/face.svg': PICTURE },
      during: async ({ page }) => {
        for (const name of ['open', 'more', 'face']) await page.click(`.${name}`);
      },
    });
    assert.deepStrictEqual({
      clicks: lines.filter(({ category }) => category === 'ui.click').length,
      readable: readable(sent, ['Open the chat with Ada', 'Last seen on Monday', 'Written in Florence', 'Portrait of Grace']),
    }, { clicks: 3, readable: [] });
  });

  test('a tooltip a page keeps for Bootstrap cannot be read in it', async () => {
    const { sent } = await recorded({ html: '<button data-bs-toggle="tooltip" data-bs-title="Last seen on Monday">1</button>' });
    assert.deepStrictEqual(readable(sent, ['Last seen on Monday']), []);
  });

  test('leaving the window and coming back to it are a line each in it', async () => {
    const { lines } = await recorded({
      html: '<p>Account</p>',
      // This Chrome has no other window to go to
      during: ({ call }) => call(() => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      }),
    });
    assert.deepStrictEqual(['ui.blur', 'ui.focus'].filter((wanted) => !lines.some(({ category }) => category === wanted)), []);
  });

  test('the part sent as the recording stops holds no line of the console either', async () => {
    const { sent, parts } = await recorded({
      html: '<p>Account</p>',
      end: ({ call }) => call(async ({ sentry }) => {
        console.log('Signed in as', { email: 'ada@brand.test', name: 'Lovelace' });
        document.body.append(Object.assign(document.createElement('p'), { className: 'last' }));
        // The recorder hears of the change first
        await Promise.resolve();
        await sentry.getReplay().stop();
      }),
    });

    const { event, recorded: held } = parts.at(-1);
    assert.ok(elementsOf(held).some(({ attributes }) => attributes?.class === 'last'), 'what happened right before the stop was sent');
    assert.deepStrictEqual({ breadcrumbs: event.breadcrumbs ?? [], readable: readable(sent, ['Signed in as', 'ada@brand.test', 'Lovelace']) }, { breadcrumbs: [], readable: [] });
  });

  test('nothing the page printed on the console is in it', async () => {
    const { sent } = await recorded({
      html: '<p>Account</p>',
      during: ({ call }) => call(() => { console.log('Signed in as', { email: 'ada@brand.test', name: 'Lovelace' }); }),
    });
    assert.deepStrictEqual(readable(sent, ['Signed in as', 'ada@brand.test', 'Lovelace']), []);
  });

  test('no sign-in key the page was opened with, or came from, is in it, and the page\'s path is', async () => {
    const { sent } = await recorded({
      routes: { '/account': { body: '<!doctype html><p>Account</p>' } },
      arrive: async (page) => {
        await page.goto('https://brand.test/account?authPrivateKey=key-of-this-page', { referer: 'https://brand.test/signin?authPrivateKey=key-of-the-last' });
        await page.evaluate(() => history.replaceState(null, '', '/account'));
      },
    });
    assert.deepStrictEqual(readable(sent, ['/account', '/signin', 'key-of-this-page', 'key-of-the-last']), ['/account', '/signin']);
  });

  test('a token the page writes into its own address is not in it, nor in the click after it', async () => {
    const { sent, lines } = await recorded({
      html: '<button class="allow">Allow</button>',
      during: async ({ call, page }) => {
        await call(() => { history.pushState(null, '', '/token?authToken=the-token'); });
        await page.click('.allow');
      },
    });
    assert.ok(lines.some(({ category }) => category === 'ui.slowClickDetected'), 'the line on a click with the page\'s address in it is there');
    assert.deepStrictEqual(readable(sent, ['/token', 'the-token']), ['/token']);
  });

  const LIGHTHOUSE = 'Mozilla/5.0 (Linux; Android 11) Chrome/120.0 Mobile Safari/537.36 Chrome-Lighthouse';
  const NEVER = { replaysSessionSampleRate: 0, replaysOnErrorSampleRate: 0 };
  for (const [who, { driven = false, userAgent = null, rates = {} }, records] of [
    ['a visitor of a brand that set no rate', {}, true],
    ['a visitor of a brand that set both rates to 0', { rates: NEVER }, false],
    ['a test browser', { driven: true }, false],
    ['Lighthouse', { userAgent: LIGHTHOUSE }, false],
  ]) {
    test(`createRecorder() answers ${records ? 'a recorder' : 'an empty list'} for ${who}`, async () => {
      const { load, call, page } = await casePage();
      if (userAgent) await page.setUserAgent({ userAgent });
      await page.reload();
      await load({ monitoring: BROWSER, sentry: SDK });
      const names = await call(({ monitoring, sentry }, config, isDriven) => {
        Object.defineProperty(navigator, 'webdriver', { value: isDriven });
        return monitoring.createRecorder({ Sentry: sentry, config }).map(({ name }) => name);
      }, { dsn: DSN, ...rates }, driven);
      assert.strictEqual(names.includes('Replay'), records);
      if (!records) assert.deepStrictEqual(names, []);
    });
  }
});
