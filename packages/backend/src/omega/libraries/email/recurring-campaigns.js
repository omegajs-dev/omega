/**
 * omega's own recurring campaigns: a seasonal sale for each lapsed or free audience, and the
 * weekly newsletter. Each role's are off until its `recurring` switch is on (recurringOff). The
 * campaign cron ensures them at the start of every run (events/cron/frequent/marketing-campaigns.js).
 *
 * Each definition is `{ id, doc, enforced }`: `doc` is written only when the
 * campaign is missing, and `enforced` maps a field path to the value every run
 * puts back. Every other field is the brand's to change (sendAt advances,
 * recurrence timing, content edits). Ids and names name no timing, so a brand
 * can change a recurrence without breaking its id.
 */
const { isDeepStrictEqual } = require('node:util');
const _ = require('lodash');
const { nextWeekday, nextNthWeekday } = require('./constants.js');
const { emailRoleOn, marketingOn } = require('@omega.js/config/env-when');
const { stamp } = require('@omega.js/client/modules/stamp.js');

const COLLECTION = 'marketing-campaigns';

// The sales all go out on the 2nd Wednesday of the month, 17:30 UTC
const SALE_RECURRENCE = { pattern: 'monthly-weekday', nth: 2, day: 3, hour: 17, minute: 30 };

/**
 * One seasonal sale campaign for an audience segment.
 * @param {object} sale - The audience's id, segments and copy.
 * @param {object} metadata - The created/updated stamps.
 * @returns {{id: string, doc: object, enforced: object}} The definition.
 */
function saleCampaign(sale, metadata) {
  return {
    id: sale.id,
    doc: {
      settings: {
        name: sale.name,
        subject: sale.subject,
        preheader: sale.preheader,
        template: 'card',
        sender: 'marketing',
        providers: ['campaigns'],
        segments: sale.segments,
        excludeSegments: sale.excludeSegments,
        data: { content: sale.content },
      },
      sendAt: nextNthWeekday(SALE_RECURRENCE.nth, SALE_RECURRENCE.day, SALE_RECURRENCE.hour, SALE_RECURRENCE.minute),
      status: 'pending',
      type: 'email',
      recurrence: { ...SALE_RECURRENCE },
      metadata,
    },
    enforced: {
      'type': 'email',
      'settings.template': 'card',
      'settings.providers': ['campaigns'],
      'settings.sender': 'marketing',
      'settings.segments': sale.segments,
      'settings.excludeSegments': sale.excludeSegments,
    },
  };
}

/**
 * The recurring campaign definitions, their first sendAt computed from now.
 * @returns {Array<{id: string, doc: object, enforced: object}>} The five definitions.
 */
function recurringCampaigns() {
  const now = stamp();
  const metadata = { created: now, updated: now };

  const sales = [
    {
      id: '_recurring-sale-free',
      name: '{holiday.name} Sale: Free Users',
      subject: '{holiday.name} Sale: {discount.percent}% Off!',
      preheader: 'Limited time offer from {brand.name}',
      segments: ['subscription_free'],
      excludeSegments: ['subscription_paid'],
      content: {
        title: '{holiday.name} Sale!',
        message: [
          'You\'ve been using **{brand.name}** on our free plan, and we think you\'ll love what\'s on the other side.',
          '',
          'For a limited time, upgrade to Premium and get **{discount.percent}% off** your first month.',
          '',
          'Use code **{discount.code}** at checkout.',
        ].join('\n'),
        button: { text: 'Upgrade Now →', url: '{brand.url}/pricing' },
        discountCode: 'UPGRADE15',
      },
    },
    {
      id: '_recurring-sale-churned-trial',
      name: '{holiday.name} Sale: Churned Trial',
      subject: 'Your trial ended: come back for {discount.percent}% off!',
      preheader: 'We saved your spot at {brand.name}',
      segments: ['subscription_churned_trial'],
      excludeSegments: ['subscription_paid'],
      content: {
        title: 'Come Back to {brand.name}!',
        message: [
          'Your free trial may have ended, but we haven\'t forgotten about you.',
          '',
          'For our **{holiday.name}** offer, get **{discount.percent}% off** your first month of Premium.',
          '',
          'Use code **{discount.code}** at checkout.',
        ].join('\n'),
        button: { text: 'Reactivate Now →', url: '{brand.url}/pricing' },
        discountCode: 'COMEBACK20',
      },
    },
    {
      id: '_recurring-sale-churned-paid',
      name: '{holiday.name} Sale: Churned Paid',
      subject: 'We miss you: here\'s {discount.percent}% off to come back',
      preheader: '{holiday.name} offer from {brand.name}',
      segments: ['subscription_churned_paid'],
      excludeSegments: ['subscription_paid'],
      content: {
        title: 'We Miss You at {brand.name}!',
        message: [
          'It\'s been a while since you cancelled, and a lot has changed.',
          '',
          'For our **{holiday.name}** offer, get **{discount.percent}% off** your next month.',
          '',
          'Use code **{discount.code}** at checkout.',
        ].join('\n'),
        button: { text: 'Come Back →', url: '{brand.url}/pricing' },
        discountCode: 'MISSYOU25',
      },
    },
    {
      id: '_recurring-sale-cancelled',
      name: '{holiday.name} Sale: Cancelled',
      subject: 'Ready to give {brand.name} another try?',
      preheader: '{holiday.name} offer: {discount.percent}% off',
      segments: ['subscription_cancelled'],
      excludeSegments: ['subscription_paid', 'subscription_churned_paid', 'subscription_churned_trial'],
      content: {
        title: 'Give {brand.name} Another Try!',
        message: [
          'We know things didn\'t work out before, and that\'s okay.',
          '',
          'For our **{holiday.name}** offer, get **{discount.percent}% off** your first month back.',
          '',
          'Use code **{discount.code}** at checkout. No pressure, just an open door.',
        ].join('\n'),
        button: { text: 'Try Again →', url: '{brand.url}/pricing' },
        discountCode: 'TRYAGAIN10',
      },
    },
  ];

  const newsletter = {
    id: '_recurring-newsletter',
    doc: {
      settings: {
        name: '{brand.name} Newsletter: {date.month} {date.year}',
        subject: '',
        preheader: '',
        sender: 'newsletter',
        providers: ['newsletter'],
      },
      sendAt: nextWeekday(3, 17, 30),
      status: 'pending',
      type: 'email',
      generator: 'newsletter',
      recurrence: { pattern: 'weekly', day: 3, hour: 17, minute: 30 },
      metadata,
    },
    enforced: {
      'type': 'email',
      'generator': 'newsletter',
      'settings.providers': ['newsletter'],
      'settings.sender': 'newsletter',
    },
  };

  return [...sales.map((sale) => saleCampaign(sale, metadata)), newsletter];
}

/**
 * Why omega does not send its own campaign: the `recurring` switch of the role it goes through
 * is off. omega's own are the five definitions, by id, and whatever the AI writes.
 * @param {object} config - The brand config.
 * @param {{id: string, generator?: string}} campaign - A stored campaign, or a definition.
 * @returns {string|null} The reason, null while that switch is on and for a campaign a person made.
 */
function recurringOff(config, { id, generator }) {
  const definition = recurringCampaigns().find((campaign) => campaign.id === id);
  const role = generator === 'newsletter' ? 'newsletter' : definition?.doc.settings.providers[0];

  if (!role) {
    return null;
  }

  const recurringOn = marketingOn(`${role}.recurring`);

  return recurringOn(config) ? null : `omega's own ${role} mail is off (${recurringOn.path} is not true)`;
}

/**
 * Create each missing recurring campaign and put back the enforced fields of
 * each existing one, writing nothing else. Running it twice equals running once.
 * While a campaign's role or that role's `recurring` switch is off, it is neither
 * created nor enforced, and an existing one is kept as the brand left it.
 * @param {object} admin - firebase-admin.
 * @param {object} config - The brand config.
 * @returns {Promise<{created: string[], enforced: string[]}>} The ids created, and the ids whose enforced fields were put back.
 */
async function ensureRecurringCampaigns(admin, config) {
  const firestore = admin.firestore();
  const created = [];
  const enforced = [];
  const campaigns = recurringCampaigns().filter(({ id, doc }) => emailRoleOn(doc.settings.providers[0])(config)
    && !recurringOff(config, { id, generator: doc.generator }));

  for (const campaign of campaigns) {
    const ref = firestore.doc(`${COLLECTION}/${campaign.id}`);
    const snapshot = await ref.get();

    if (!snapshot.exists) {
      await ref.set(campaign.doc);
      created.push(campaign.id);
      continue;
    }

    const data = snapshot.data();
    const drift = Object.entries(campaign.enforced).filter(([path, value]) => !isDeepStrictEqual(_.get(data, path), value));

    if (!drift.length) {
      continue;
    }

    await ref.update({ ...Object.fromEntries(drift), 'metadata.updated': stamp() });
    enforced.push(campaign.id);
  }

  return { created, enforced };
}

module.exports = { recurringCampaigns, recurringOff, ensureRecurringCampaigns };
