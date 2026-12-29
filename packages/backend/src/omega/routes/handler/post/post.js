/**
 * POST /handler/post - Create post handler (with invoice and notification)
 * Admin-only endpoint that creates invoices and sends notifications for guest posts
 */
import fetch from 'wonderful-fetch';
import { toDecimal } from '@omega.js/config/amounts';
import { requireAdmin } from '../../../helpers/guards.js';
import env from '../../../libraries/env.js';
import notification from '../../../libraries/notification.js';
import { brandCurrency } from '../../../libraries/payment/money.js';

export default async ({ ctx, omega, user, data, analytics }) => {
  requireAdmin(user);

  // Here and not in the schema, which has no word for a whole number
  if (data.invoiceUnitAmount && !Number.isInteger(data.invoiceUnitAmount)) {
    return ctx.respond('invoiceUnitAmount must be a whole number in the smallest unit of the currency, such as 7000 for $70.00', { code: 400 });
  }

  const response = {
    invoice: {
      success: false,
      data: {},
    },
    notification: {
      success: false,
      data: {},
    }
  };

  const postSlug = `/blog/${data.url}`;
  const invoiceNote = `GP to ${omega.config.brand.name} \nSlug: ${postSlug} \n\n${data.invoiceNote}`;

  // Create and send invoice if email and price are provided
  if (data.invoiceEmail && data.invoiceUnitAmount) {
    const currency = brandCurrency(omega.config);

    // Create invoice. ITW wrapper wire contract: the wrapper Cloud Function runs an
    // older backend whose auth reads exactly this `backendManagerKey` payload field.
    // It moves to the omega-admin-key header only when ITW's wrapper migrates to the
    // new stack: never "fix" it from this side alone.
    const createdInvoice = await fetch('https://us-central1-itw-creative-works.cloudfunctions.net/wrapper', {
      method: 'POST',
      response: 'json',
      body: {
        backendManagerKey: env.get('OMEGA_ADMIN_KEY'),
        method: 'post',
        service: 'paypal',
        command: 'v2/invoicing/invoices',
        body: {
          detail: {
            currency_code: currency,
            note: invoiceNote,
            memo: invoiceNote,
          },
          primary_recipients: [
            {
              billing_info: {
                email_address: data.invoiceEmail,
              },
            }
          ],
          items: [
            {
              name: 'GP',
              description: `Slug: ${postSlug}`,
              quantity: '1',
              unit_amount: {
                currency_code: currency,
                value: toDecimal(data.invoiceUnitAmount, currency),
              },
              unit_of_measure: 'QUANTITY',
            },
          ],
        }
      },
    }).catch(e => e);

    if (createdInvoice instanceof Error) {
      return ctx.respond(createdInvoice.message, { code: 500 });
    }

    // Send invoice
    const createdInvoiceId = (createdInvoice?.href ?? '').split('/').pop();
    // Send invoice — same ITW-wrapper wire pin as the create call above
    const sentInvoice = await fetch('https://us-central1-itw-creative-works.cloudfunctions.net/wrapper', {
      method: 'POST',
      response: 'json',
      body: {
        backendManagerKey: env.get('OMEGA_ADMIN_KEY'),
        service: 'paypal',
        command: `v2/invoicing/invoices/${createdInvoiceId}/send`,
        method: 'post',
        body: {}
      },
    }).catch(e => e);

    if (sentInvoice instanceof Error) {
      return ctx.respond(sentInvoice.message, { code: 500 });
    }

    response.invoice = {
      success: true,
      data: sentInvoice,
    };
  }

  // Send notification (unless explicitly disabled)
  if (data.sendNotification !== false) {
    try {
      const brandmark = omega.config.brand.images?.brandmark;
      const result = await notification.send(ctx, {
        title: data.title,
        body: `"${data.title}" was just published on our blog. It's a great read and we think you'll enjoy the content!`,
        clickAction: `${omega.project.websiteUrl}/blog`,
        // brand.images stores site-relative paths: the push icon must be a
        // fetchable URL, resolved against THIS environment's website origin
        icon: brandmark ? new URL(brandmark, omega.project.websiteUrl).href : undefined,
      });

      // send() logs its own failure and answers it as `error`
      response.notification = {
        success: !result.error,
        data: result,
      };
    } catch (e) {
      ctx.error('Failed to send notification:', e);
    }
  }

  // Track analytics
  analytics.event('handler/post', { action: 'create' });

  return ctx.respond(response);
};
