const { titleCase } = require('@omega.js/client/modules/text-case.js');

/**
 * Extract customer name from a raw payment provider resource
 *
 * @param {object} resource - Raw provider resource (Stripe subscription, session, invoice)
 * @param {string} resourceType - 'subscription' | 'session' | 'invoice'
 * @returns {{ first: string, last: string }|null}
 */
function extractCustomerName(resource, resourceType) {
  let fullName = null;

  // Checkout sessions have customer_details.name
  if (resourceType === 'session') {
    fullName = resource.customer_details?.name;
  }

  // Invoices have customer_name
  if (resourceType === 'invoice') {
    fullName = resource.customer_name;
  }

  // PayPal orders have payer.name
  if (resourceType === 'order') {
    const givenName = resource.payer?.name?.given_name;
    const surname = resource.payer?.name?.surname;

    if (givenName) {
      return {
        first: titleCase(givenName),
        last: surname ? titleCase(surname) : null,
      };
    }
  }

  // Chargebee subscriptions carry shipping_address / billing_address with first_name + last_name
  if (resourceType === 'subscription') {
    const addr = resource.shipping_address || resource.billing_address;
    if (addr?.first_name) {
      return {
        first: titleCase(addr.first_name),
        last: addr.last_name ? titleCase(addr.last_name) : null,
      };
    }
  }

  if (!fullName) {
    return null;
  }

  const parts = fullName.trim().split(/\s+/);
  return {
    first: titleCase(parts[0]) || null,
    last: titleCase(parts.slice(1).join(' ')) || null,
  };
}

module.exports = { extractCustomerName };
