/**
 * The payload shapers more than one catalog event maps through: the canonical params in,
 * one provider's own dialect out (docs/shared/analytics.md § The catalog contract). The
 * specs to check a field against before an edit are the ones catalog.js lists.
 */

// Drop keys a caller did not supply: a provider payload carrying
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
    // `contents` are the members that carry every product.
    content_name: items.length === 1 ? items[0].item_name : undefined,
    content_type: items.length ? 'product' : undefined,
    currency: params.currency,
    value: params.value,
    // "The number of items that a user tries to buy", so two seats on one line
    // are two items, and a line naming no quantity is one of that thing.
    num_items: items.length ? items.reduce((total, item) => total + (item.quantity ?? 1), 0) : undefined,
    // The transaction's own id, in Meta's vocabulary. The dedupe `event_id` is
    // not this: Meta reads that as the pair-key for one browser/server fire and
    // never as the order.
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
    // 2.0's `properties.order_id`, Meta's `order_id` twin.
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

module.exports = {
  metaCommerce,
  tiktokCommerce,
  metaAudienceSignal,
  tiktokAudienceSignal,
  metaSearch,
  tiktokSearch,
  googleRecurring,
};
