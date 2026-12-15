/**
 * The event catalog: the SSOT for every analytics event OMEGA fires, one entry per event.
 * Every entry key, and the rest of the contract: docs/shared/analytics.md § The catalog contract.
 * MANDATORY BEFORE ANY EDIT BELOW: check the event's `name`, `kind` and params LIVE against
 * these specs, never from memory. A platform renames and retires events.
 *   GA4        https://support.google.com/analytics/answer/9267735
 *   Meta       https://www.facebook.com/business/help/402791146561655
 *   Meta pixel https://developers.facebook.com/docs/meta-pixel/reference
 *   TikTok     https://ads.tiktok.com/help/article/standard-events-parameters
 *   TikTok 2.0 https://business-api.tiktok.com/portal/docs?id=1771100865818625
 *   GA4 dedupe https://support.google.com/analytics/answer/12313109 (`transaction_id` is one CHARGE's)
 */

// Drop keys a caller did not supply — a provider payload carrying
// `content_name: undefined` is noise, not data.
function compact(payload) {
  const out = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

// ─── Shared provider shapers ────────────────────────────────────────────────

// Meta's commerce vocabulary: content_ids + contents + num_items instead of GA4's
// items[]. BOTH id carriers ride: Meta accepts either, and the priced objects are what a
// catalog campaign can match on. The object's field names are Meta's own (`id`,
// `quantity`, `item_price`), never GA4's.
function metaCommerce(params) {
  const items = Array.isArray(params.items) ? params.items : [];

  return compact({
    content_ids: items.length ? items.map((item) => item.item_id) : undefined,
    contents: items.length ? items.map((item) => compact({
      id: item.item_id,
      // Meta's object requires id + quantity; a line naming none is one of it,
      // the same answer num_items gives below
      quantity: item.quantity ?? 1,
      item_price: item.price,
    })) : undefined,
    // "Name of the page/product", SINGULAR. This named items[0] for a whole
    // cart, which labels a two-product order with one of them; `content_ids` and
    // `contents` are the members that carry every product [#498].
    content_name: items.length === 1 ? items[0].item_name : undefined,
    content_type: items.length ? 'product' : undefined,
    currency: params.currency,
    value: params.value,
    // "The number of items that a user tries to buy", so two seats on one line
    // are two items, and a line naming no quantity is one of that thing [#498].
    num_items: items.length ? items.reduce((total, item) => total + (item.quantity ?? 1), 0) : undefined,
    // The transaction's own id, in Meta's vocabulary. The dedupe `event_id` is
    // not this: Meta reads that as the pair-key for one browser/server fire and
    // never as the order [#498].
    order_id: params.transaction_id,
  });
}

// TikTok's commerce vocabulary: a `contents` ARRAY of product objects beside
// `content_ids`, which its standard-events page recommends on every commerce event.
// `content_type` sits at the properties level, where Events API 2.0 documents it: the
// per-item one belongs to the older Pixel SDK model.
function tiktokCommerce(params) {
  const items = Array.isArray(params.items) ? params.items : [];

  return compact({
    content_ids: items.length ? items.map((item) => item.item_id) : undefined,
    contents: items.length ? items.map((item) => compact({
      content_id: item.item_id,
      content_name: item.item_name,
      content_category: item.item_category,
      price: item.price,
      quantity: item.quantity,
    })) : undefined,
    content_type: items.length ? 'product' : undefined,
    currency: params.currency,
    value: params.value,
    // 2.0's `properties.order_id`, Meta's `order_id` twin [#498].
    order_id: params.transaction_id,
  });
}

// A churn moment's ad-platform half: an EXCLUSION-AUDIENCE signal, never money. Neither
// platform can subtract revenue, so a cancellation or a refund carrying its amount would
// ADD to the return their ads manager reports. GA4 keeps the real value and nets it.
function metaAudienceSignal(params) {
  // `contents` comes off whole: its `item_price` IS the amount, and Meta's object
  // requires `id` + `quantity`, so a stripped one would be malformed. `content_ids`
  // already names the plan, which is all an exclusion audience needs.
  const { contents, ...signal } = metaCommerce(params);

  return { ...signal, value: 0 };
}

function tiktokAudienceSignal(params) {
  // TikTok's per-item `price` and `quantity` come off with the value: zeroing one field
  // while the amount rides inside `contents` is not a zero-value signal. What is left
  // is who and which plan, which is the whole point of the audience.
  const signal = tiktokCommerce(params);

  return compact({
    ...signal,
    contents: signal.contents
      ? signal.contents.map(({ price, quantity, ...content }) => content)
      : undefined,
    value: 0,
  });
}

// Both ad platforms call the query `search_string`; GA4 calls it `search_term`.
function metaSearch(params) {
  return compact({
    search_string: params.search_term,
    content_category: params.content_category,
  });
}

function tiktokSearch(params) {
  return compact({
    search_string: params.search_term,
  });
}

// The recurring-revenue events ride GA4's standard `purchase` under their own
// canonical name, so the flag that tells them apart in GA4 is set here.
function googleRecurring(params) {
  return { ...params, is_recurring: true };
}

// The canonical commerce param contract, shared by every money event.
const COMMERCE_PARAMS = ['transaction_id', 'value', 'currency', 'items', 'is_trial', 'is_recurring', 'payment_provider', 'payment_frequency'];

// A plan change is the one money event with a BEFORE: `items` is the plan the
// subscriber moved to, and these carry the one they came from, so the direction
// of the switch is readable without a second event
// ([#407](https://github.com/Omega-JS-Stack/omega/issues/407)).
const PLAN_CHANGE_PARAMS = [...COMMERCE_PARAMS, 'previous_item_id', 'previous_item_name', 'previous_value'];

// ─── The catalog ────────────────────────────────────────────────────────────

const CATALOG = {
  // ─── Auth ───

  // The funnel entry, fired when the signup form is submitted. No provider
  // mapping: the signup FUNNEL is ours to read, not an ad platform's.
  sign_up_started: {
    params: ['method'],
    placement: 'client',
    providers: {},
  },

  sign_up: {
    params: ['method', 'user_id'],
    placement: 'both',
    providers: {
      google: { name: 'sign_up', kind: 'standard' },
      meta: { name: 'CompleteRegistration', kind: 'standard' },
      tiktok: { name: 'CompleteRegistration', kind: 'standard' },
    },
  },

  login: {
    params: ['method', 'user_id'],
    placement: 'client',
    providers: {
      google: { name: 'login', kind: 'standard' },
      // Neither ad platform defines a Login event — today's call sites already
      // fire it as a custom one, and the catalog says so out loud.
      meta: { name: 'Login', kind: 'custom' },
      tiktok: { name: 'Login', kind: 'custom' },
    },
  },

  // Deliberately unmapped everywhere: a logout is not an ad signal, and GA4
  // reads the session end on its own.
  logout: {
    params: [],
    placement: 'client',
    providers: {},
  },

  password_reset: {
    params: ['method', 'status'],
    placement: 'client',
    providers: {
      google: { name: 'password_reset', kind: 'custom' },
      meta: { name: 'PasswordReset', kind: 'custom' },
      tiktok: { name: 'SubmitForm', kind: 'standard' },
    },
  },

  // Every platform hears the page view through THIS entry, never a raw pixel call, so it
  // walks the same consent gate as every other event. Pass-through: each pixel reads the
  // URL itself when a fire carries none.
  page_view: {
    params: ['page_path', 'page_title', 'page_location'],
    placement: 'client',
    providers: {
      google: { name: 'page_view', kind: 'standard' },
      meta: { name: 'PageView', kind: 'standard' },
      // TikTok's page view is a pixel METHOD it manages itself (`ttq.page()`).
      // `ttq.track('Pageview')` is not in its documented surface and would risk a
      // Pageview metric that silently reads zero. The transport calls the method; the
      // name and the `custom` kind stay for the catalog and the fire log.
      tiktok: { name: 'Pageview', kind: 'custom', method: 'page' },
    },
  },

  // The page_view twin for the runtimes that have screens, not pages —
  // desktop's renderers fire it through the main-process singleton.
  screen_view: {
    params: ['screen_name'],
    placement: 'client',
    providers: {
      google: { name: 'screen_view', kind: 'standard' },
    },
  },

  // ─── Commerce (client funnel) ───

  view_item: {
    params: ['currency', 'value', 'items'],
    placement: 'client',
    providers: {
      google: { name: 'view_item', kind: 'standard' },
      meta: { name: 'ViewContent', kind: 'standard', map: metaCommerce },
      tiktok: { name: 'ViewContent', kind: 'standard', map: tiktokCommerce },
    },
  },

  // The pricing page's monthly/yearly switch. Both platforms define ViewContent as a
  // PAGE or product view and a toggle is neither, so all three hear a custom event.
  pricing_toggle: {
    params: ['billing_type'],
    placement: 'client',
    providers: {
      google: { name: 'pricing_toggle', kind: 'custom' },
      meta: { name: 'PricingToggle', kind: 'custom' },
      tiktok: { name: 'PricingToggle', kind: 'custom' },
    },
  },

  add_to_cart: {
    params: ['currency', 'value', 'items'],
    placement: 'client',
    providers: {
      google: { name: 'add_to_cart', kind: 'standard' },
      meta: { name: 'AddToCart', kind: 'standard', map: metaCommerce },
      tiktok: { name: 'AddToCart', kind: 'standard', map: tiktokCommerce },
    },
  },

  begin_checkout: {
    params: ['currency', 'value', 'items'],
    placement: 'client',
    providers: {
      google: { name: 'begin_checkout', kind: 'standard' },
      meta: { name: 'InitiateCheckout', kind: 'standard', map: metaCommerce },
      tiktok: { name: 'InitiateCheckout', kind: 'standard', map: tiktokCommerce },
    },
  },

  add_payment_info: {
    params: ['currency', 'value', 'payment_type', 'items'],
    placement: 'client',
    providers: {
      google: { name: 'add_payment_info', kind: 'standard' },
      meta: { name: 'AddPaymentInfo', kind: 'standard', map: metaCommerce },
      tiktok: { name: 'AddPaymentInfo', kind: 'standard', map: tiktokCommerce },
    },
  },

  // ─── Commerce (server truth) ───

  // The backend's payment webhook owns the revenue; the BROWSER half adds the retargeting
  // signal and GA4's session and campaign. Both halves name the ORDER, as `transaction_id`
  // for GA4 and as the `<canonical>.<order id>` event id for the ad platforms, so each
  // counts one purchase: docs/shared/analytics.md § The placement rule.
  purchase: {
    params: COMMERCE_PARAMS,
    placement: 'both',
    providers: {
      google: { name: 'purchase', kind: 'standard' },
      meta: { name: 'Purchase', kind: 'standard', map: metaCommerce },
      // TikTok RETIRED CompletePayment: `Purchase` — "when a visitor makes a
      // purchase" — is the standard event its live list names, and the only one
      // it documents `value`/`currency` for ([#652]).
      tiktok: { name: 'Purchase', kind: 'standard', map: tiktokCommerce },
    },
  },

  // A trial checkout's own conversion, at value 0. Its browser half fires this name and
  // never `purchase`: two different event names never deduplicate, so each platform would
  // count two conversions. That half is Meta and TikTok only, since GA4's trial_start is
  // a custom event with no dedupe, owned by the server.
  trial_start: {
    params: COMMERCE_PARAMS,
    placement: 'both',
    providers: {
      // GA4 has no trial_start in its standard set — an explicit custom event.
      google: { name: 'trial_start', kind: 'custom' },
      meta: { name: 'StartTrial', kind: 'standard', map: metaCommerce },
      // TikTok's own StartTrial — "when a customer begins a free trial for your
      // product or service" — replaces the Subscribe this claimed, which TikTok
      // defines as subscribing, paid subscriptions included ([#652]).
      tiktok: { name: 'StartTrial', kind: 'standard', map: tiktokCommerce },
    },
  },

  // The FIRST real charge after a trial. Every REAL CHARGE is a purchase to all three
  // platforms, so revenue lands in the revenue report; the pair `is_trial: true` +
  // `is_recurring: false` marks it in GA4's stream, so the conversion is still countable
  // on its own.
  trial_convert: {
    params: COMMERCE_PARAMS,
    placement: 'server',
    providers: {
      google: { name: 'purchase', kind: 'standard' },
      meta: { name: 'Purchase', kind: 'standard', map: metaCommerce, actionSource: 'system_generated' },
      tiktok: { name: 'Purchase', kind: 'standard', map: tiktokCommerce },
    },
  },

  // The other end of the same funnel: a trial that ended without ever paying. GA4-only,
  // and DELIBERATELY out of the exclusion lane of the two entries below: a lapsed
  // trialist is a win-back audience worth RETARGETING, not somebody to hide ads from.
  trial_lapse: {
    params: COMMERCE_PARAMS,
    placement: 'server',
    providers: {
      google: { name: 'trial_lapse', kind: 'custom' },
    },
  },

  // GA4's own refund event, fired by the payment webhook's refund transitions.
  // The ad platforms hear a zero-value custom `Refund` — an audience to stop
  // paying to reach, and the one thing they can do with a churn moment.
  refund: {
    params: ['transaction_id', 'value', 'currency', 'items'],
    placement: 'server',
    providers: {
      google: { name: 'refund', kind: 'standard' },
      meta: { name: 'Refund', kind: 'custom', map: metaAudienceSignal },
      tiktok: { name: 'Refund', kind: 'custom', map: tiktokAudienceSignal },
    },
  },

  // The cancellation that TOOK EFFECT. Cancellation-REQUESTED stays event-less by
  // design: a schedule changed, nothing ended, no money moved, and the
  // subscription may never cancel at all.
  subscription_cancel: {
    params: COMMERCE_PARAMS,
    placement: 'server',
    providers: {
      google: { name: 'subscription_cancel', kind: 'custom' },
      meta: { name: 'SubscriptionCancel', kind: 'custom', map: metaAudienceSignal },
      tiktok: { name: 'SubscriptionCancel', kind: 'custom', map: tiktokAudienceSignal },
    },
  },

  // The uncancel — a scheduled cancellation withdrawn. The request had no event
  // to be the pair of, which is the point: a retention win is an outcome, and it
  // was completely dark before [#407].
  subscription_uncancel: {
    params: COMMERCE_PARAMS,
    placement: 'server',
    providers: {
      google: { name: 'subscription_uncancel', kind: 'custom' },
    },
  },

  // An upgrade or downgrade between two paid plans. GA4-only: no money moves at
  // the switch itself, and firing a platform's Subscribe here would count a
  // second subscription for a customer who already has one.
  subscription_plan_change: {
    params: PLAN_CHANGE_PARAMS,
    placement: 'server',
    providers: {
      google: { name: 'subscription_plan_change', kind: 'custom' },
    },
  },

  // A renewal and a recovered payment are CHARGES, so both ad platforms hear Purchase for
  // the real amount. Neither is a Subscribe, which Meta defines as the START of a paid
  // subscription. The `transaction_id` is THIS charge's, never the subscription's, or GA4
  // dedupes every renewal after the first away.
  subscription_renew: {
    params: COMMERCE_PARAMS,
    placement: 'server',
    providers: {
      google: { name: 'purchase', kind: 'standard', map: googleRecurring },
      meta: { name: 'Purchase', kind: 'standard', map: metaCommerce, actionSource: 'system_generated' },
      tiktok: { name: 'Purchase', kind: 'standard', map: tiktokCommerce },
    },
  },

  payment_recovered: {
    params: COMMERCE_PARAMS,
    placement: 'server',
    providers: {
      google: { name: 'purchase', kind: 'standard', map: googleRecurring },
      meta: { name: 'Purchase', kind: 'standard', map: metaCommerce, actionSource: 'system_generated' },
      tiktok: { name: 'Purchase', kind: 'standard', map: tiktokCommerce },
    },
  },

  // ─── Engagement ───

  // Meta's Lead is exactly this ("a submission of information by a customer with the
  // understanding that they may be contacted at a later date"), and TikTok's SubmitForm is
  // the standard event for a form; its Contact means "when a visitor contacts you".
  generate_lead: {
    params: ['lead_source', 'subject'],
    placement: 'client',
    providers: {
      google: { name: 'generate_lead', kind: 'standard' },
      meta: { name: 'Lead', kind: 'standard' },
      tiktok: { name: 'SubmitForm', kind: 'standard' },
    },
  },

  // The enterprise "talk to us" path off the pricing page.
  contact_enterprise: {
    params: ['from_page'],
    placement: 'client',
    providers: {
      google: { name: 'contact_enterprise', kind: 'custom' },
      meta: { name: 'Contact', kind: 'standard' },
      tiktok: { name: 'Contact', kind: 'standard' },
    },
  },

  // The contact form's honeypot catch. GA4 only: a spam signal is ours to
  // read, and feeding it to an ad platform would poison the audience.
  contact_form_spam: {
    params: ['content_type'],
    placement: 'client',
    providers: {
      google: { name: 'contact_form_spam', kind: 'custom' },
    },
  },

  // GA4's standard name, replacing the literal `download` today's page sends.
  file_download: {
    params: ['platform', 'download_name', 'download_url'],
    placement: 'client',
    providers: {
      google: { name: 'file_download', kind: 'standard' },
      meta: { name: 'Download', kind: 'custom' },
      tiktok: { name: 'Download', kind: 'standard' },
    },
  },

  // Meta's SubmitApplication is an application for a product, service or program, and
  // feedback applies for nothing, so Meta hears a custom event. TikTok's SubmitForm
  // ("when a visitor submits a form") fits as it stands.
  feedback_submit: {
    params: ['feedback_rating'],
    placement: 'client',
    providers: {
      google: { name: 'feedback_submit', kind: 'custom' },
      meta: { name: 'FeedbackSubmit', kind: 'custom' },
      tiktok: { name: 'SubmitForm', kind: 'standard' },
    },
  },

  // A click through to a review page is neither Meta's Lead (a submission of
  // information) nor TikTok's Contact (a visitor contacting you), so both hear
  // the canonical event as a custom one
  // ([#652](https://github.com/Omega-JS-Stack/omega/issues/652)).
  review_click: {
    params: ['review_url'],
    placement: 'client',
    providers: {
      google: { name: 'review_click', kind: 'custom' },
      meta: { name: 'ReviewClick', kind: 'custom' },
      tiktok: { name: 'ReviewClick', kind: 'custom' },
    },
  },

  // The prompt half of the review pair — ours to read, no ad signal in it.
  review_prompt_show: {
    params: ['review_url'],
    placement: 'client',
    providers: {
      google: { name: 'review_prompt_show', kind: 'custom' },
    },
  },

  search: {
    params: ['search_term', 'content_category'],
    placement: 'client',
    providers: {
      google: { name: 'search', kind: 'standard' },
      meta: { name: 'Search', kind: 'standard', map: metaSearch },
      tiktok: { name: 'Search', kind: 'standard', map: tiktokSearch },
    },
  },

  share: {
    params: ['method', 'content_type', 'item_id'],
    placement: 'client',
    providers: {
      google: { name: 'share', kind: 'standard' },
      // Neither platform defines Share — today's sites claim it as standard.
      meta: { name: 'Share', kind: 'custom' },
      tiktok: { name: 'Share', kind: 'custom' },
    },
  },

  // The share panel's copy-to-clipboard half. ClickButton is on NEITHER
  // platform's standard list — TikTok's own set runs AddPaymentInfo … ViewContent
  // and never names it — so this is a custom event on both, under the canonical
  // name ([#652](https://github.com/Omega-JS-Stack/omega/issues/652)).
  copy_link: {
    params: ['content_type', 'item_id'],
    placement: 'client',
    providers: {
      google: { name: 'copy_link', kind: 'custom' },
      meta: { name: 'CopyLink', kind: 'custom' },
      tiktok: { name: 'CopyLink', kind: 'custom' },
    },
  },

  marketing_newsletter_subscribe: {
    params: ['method'],
    placement: 'client',
    providers: {
      google: { name: 'marketing_newsletter_subscribe', kind: 'custom' },
      meta: { name: 'Lead', kind: 'standard' },
      tiktok: { name: 'Subscribe', kind: 'standard' },
    },
  },

  // The status page's incident-updates opt-in — its own event, keeping its
  // live provider dialect (TikTok reads it as a form submit, not a Subscribe).
  status_subscribe: {
    params: ['method'],
    placement: 'client',
    providers: {
      google: { name: 'status_subscribe', kind: 'custom' },
      meta: { name: 'Lead', kind: 'standard' },
      tiktok: { name: 'SubmitForm', kind: 'standard' },
    },
  },

  // ─── Exit popup ───

  // The popup trio, all custom on both ad platforms: a popup is not a page view (TikTok's
  // ViewContent), a click is not Meta's Lead ("a submission of information"), and
  // ClickButton is not on TikTok's standard list at all.
  exit_popup_show: {
    params: ['event_category', 'event_label', 'page_path'],
    placement: 'client',
    providers: {
      google: { name: 'exit_popup_show', kind: 'custom' },
      meta: { name: 'ExitPopupShow', kind: 'custom' },
      tiktok: { name: 'ExitPopupShow', kind: 'custom' },
    },
  },

  exit_popup_click: {
    params: ['event_category', 'event_label', 'destination_url'],
    placement: 'client',
    providers: {
      google: { name: 'exit_popup_click', kind: 'custom' },
      meta: { name: 'ExitPopupClick', kind: 'custom' },
      tiktok: { name: 'ExitPopupClick', kind: 'custom' },
    },
  },

  exit_popup_dismiss: {
    params: ['event_category', 'event_label'],
    placement: 'client',
    providers: {
      google: { name: 'exit_popup_dismiss', kind: 'custom' },
      meta: { name: 'ExitPopupDismiss', kind: 'custom' },
      tiktok: { name: 'ExitPopupDismiss', kind: 'custom' },
    },
  },

  // ─── Cookie consent ───
  // TikTok is deliberately unmapped: consent bookkeeping is not an ad signal.
  // (`cookie_consent_auto_accept` is DROPPED — the new consent system has no
  // auto-accept-on-scroll.)

  cookie_banner_show: {
    params: ['event_category'],
    placement: 'client',
    providers: {
      google: { name: 'cookie_banner_show', kind: 'custom' },
      meta: { name: 'CookieBannerShow', kind: 'custom' },
    },
  },

  cookie_consent_accept: {
    params: ['event_category', 'consent_type'],
    placement: 'client',
    providers: {
      google: { name: 'cookie_consent_accept', kind: 'custom' },
      meta: { name: 'CookieConsentAccept', kind: 'custom' },
    },
  },

  cookie_consent_deny: {
    params: ['event_category', 'consent_type'],
    placement: 'client',
    providers: {
      google: { name: 'cookie_consent_deny', kind: 'custom' },
      meta: { name: 'CookieConsentDeny', kind: 'custom' },
    },
  },

  cookie_policy_reopen: {
    params: ['event_category'],
    placement: 'client',
    providers: {
      google: { name: 'cookie_policy_reopen', kind: 'custom' },
      meta: { name: 'CookiePolicyReopen', kind: 'custom' },
    },
  },

  // ─── Account & portal ───
  // Action buckets: one event with an `action`/`section_name` param, never a
  // per-action event sprawl (the inventory ruling).

  user_section_view: {
    params: ['section_name'],
    placement: 'client',
    providers: {
      google: { name: 'user_section_view', kind: 'custom' },
    },
  },

  user_billing_action: {
    params: ['action'],
    placement: 'client',
    providers: {
      google: { name: 'user_billing_action', kind: 'custom' },
    },
  },

  user_refund_request: {
    params: ['action'],
    placement: 'client',
    providers: {
      google: { name: 'user_refund_request', kind: 'custom' },
    },
  },

  user_data_request: {
    params: ['action'],
    placement: 'client',
    providers: {
      google: { name: 'user_data_request', kind: 'custom' },
    },
  },

  marketing_email_subscribe: {
    params: ['content_type'],
    placement: 'client',
    providers: {
      google: { name: 'marketing_email_subscribe', kind: 'custom' },
      meta: { name: 'EmailSubscribe', kind: 'custom' },
    },
  },

  marketing_email_unsubscribe: {
    params: ['content_type'],
    placement: 'client',
    providers: {
      google: { name: 'marketing_email_unsubscribe', kind: 'custom' },
      meta: { name: 'EmailUnsubscribe', kind: 'custom' },
    },
  },

  // ─── Notifications ───

  notification_permission_request: {
    params: [],
    placement: 'client',
    providers: {
      google: { name: 'notification_permission_request', kind: 'custom' },
    },
  },

  notification_permission_grant: {
    params: [],
    placement: 'client',
    providers: {
      google: { name: 'notification_permission_grant', kind: 'custom' },
    },
  },

  notification_permission_deny: {
    params: [],
    placement: 'client',
    providers: {
      google: { name: 'notification_permission_deny', kind: 'custom' },
    },
  },

  notification_subscribe: {
    params: [],
    placement: 'server',
    providers: {
      google: { name: 'notification_subscribe', kind: 'custom' },
    },
  },

  notification_unsubscribe: {
    params: [],
    placement: 'server',
    providers: {
      google: { name: 'notification_unsubscribe', kind: 'custom' },
    },
  },

  // ─── Surfaces ───

  vert_click: {
    params: ['vert_id', 'vert_lane', 'vert_campaign', 'vert_slot', 'vert_source'],
    placement: 'client',
    providers: {
      google: { name: 'vert_click', kind: 'custom' },
    },
  },

  extension_install: {
    params: ['browser', 'install_url'],
    placement: 'client',
    providers: {
      google: { name: 'extension_install', kind: 'custom' },
      meta: { name: 'ExtensionInstall', kind: 'custom' },
      tiktok: { name: 'Download', kind: 'standard' },
    },
  },

  app_launch: {
    params: [],
    placement: 'client',
    providers: {
      google: { name: 'app_launch', kind: 'custom' },
    },
  },

  // The 404 page's own event, carrying the path that missed. GA4 only: a broken
  // link is ours to fix, never an ad signal.
  page_not_found: {
    params: ['path'],
    placement: 'client',
    providers: {
      google: { name: 'page_not_found', kind: 'custom' },
    },
  },

  user_delete: {
    params: [],
    placement: 'server',
    providers: {
      google: { name: 'user_delete', kind: 'custom' },
    },
  },
};

// The placements an entry may declare.
const PLACEMENTS = ['client', 'server', 'both'];

// The provider kinds a mapping may declare.
const KINDS = ['standard', 'custom'];

/**
 * The catalog entry for a canonical event name, or null when it has none.
 * @param {string} name - The canonical event name.
 * @returns {object|null}
 */
function entryFor(name) {
  return Object.prototype.hasOwnProperty.call(CATALOG, name) ? CATALOG[name] : null;
}

module.exports = {
  CATALOG,
  PLACEMENTS,
  KINDS,
  entryFor,
  compact,
};
