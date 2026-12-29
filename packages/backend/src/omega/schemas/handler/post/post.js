/**
 * Schema for POST /handler/post
 */
export default() => ({
  url: { type: 'string', required: true },
  title: { type: 'string', required: true },
  invoiceEmail: { type: 'string' },
  // What the guest post costs, in the smallest unit of the brand's currency: 7000 is $70.00
  invoiceUnitAmount: { type: 'number' },
  invoiceNote: { type: 'string', default: '' },
  sendNotification: { type: 'boolean', default: true },
});
