/**
 * The recurring marketing campaigns every brand carries: a seasonal sale for
 * each lapsed or free audience, and the weekly newsletter. The frequent campaign
 * cron ensures them at the start of every run (events/cron/frequent/marketing-campaigns.js).
 *
 * Each definition is `{ id, doc, enforced }`: `doc` is written only when the
 * campaign is missing, and `enforced` maps a field path to the value every run
 * puts back. Every other field is the brand's to change (sendAt advances,
 * recurrence timing, content edits). Ids and names name no timing, so a brand
 * can change a recurrence without breaking its id.
 */
const _ = require('lodash');
const { nextWeekday, nextNthWeekday } = require('./constants.js');
const { marketingSwitchOn } = require('./marketing-switch.js');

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
        utm: { utm_campaign: '{holiday.name}_sale', utm_content: sale.utmContent },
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
  const stamp = timestamp();
  const metadata = { created: stamp, updated: stamp };

  const sales = [
    {
      id: '_recurring-sale-free',
      name: '{holiday.name} Sale: Free Users',
      subject: '{holiday.name} Sale: {discount.percent}% Off!',
      preheader: 'Limited time offer from {brand.name}',
      segments: ['subscription_free'],
      excludeSegments: ['subscription_paid'],
      utmContent: 'free_users',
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
      utmContent: 'churned_trial',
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
      utmContent: 'churned_paid',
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
      utmContent: 'cancelled',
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
        utm: { utm_campaign: 'newsletter_{date.month}_{date.year}', utm_content: 'newsletter' },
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
 * Create each missing recurring campaign and put back the enforced fields of
 * each existing one, writing nothing else. Running it twice equals running once.
 * With the newsletter off, the newsletter campaign is neither created nor
 * enforced, and an existing one is kept as the brand left it.
 * @param {object} admin - firebase-admin.
 * @param {object} config - The brand config.
 * @returns {Promise<{created: string[], enforced: string[]}>} The ids created, and the ids whose enforced fields were put back.
 */
async function ensureRecurringCampaigns(admin, config) {
  const firestore = admin.firestore();
  const created = [];
  const enforced = [];
  const campaigns = recurringCampaigns().filter((campaign) => campaign.doc.generator !== 'newsletter' || marketingSwitchOn(config, 'newsletter'));

  for (const campaign of campaigns) {
    const ref = firestore.doc(`${COLLECTION}/${campaign.id}`);
    const snapshot = await ref.get();

    if (!snapshot.exists) {
      await ref.set(campaign.doc);
      created.push(campaign.id);
      continue;
    }

    const data = snapshot.data();
    const drift = Object.entries(campaign.enforced).filter(([path, value]) => !_.isEqual(_.get(data, path), value));

    if (!drift.length) {
      continue;
    }

    await ref.update({ ...Object.fromEntries(drift), 'metadata.updated': timestamp() });
    enforced.push(campaign.id);
  }

  return { created, enforced };
}

function timestamp() {
  return {
    timestamp: new Date().toISOString(),
    timestampUNIX: Math.round(Date.now() / 1000),
  };
}

module.exports = { recurringCampaigns, ensureRecurringCampaigns };
