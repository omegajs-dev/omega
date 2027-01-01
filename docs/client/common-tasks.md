# Common Tasks

## Adding a New Utility Function

1. Add function to `src/modules/utilities.js`
2. Export it: `export function myFunction() { ... }`
3. Update README.md with documentation
4. Run `npm run prepare` to build

## Adding a New Module

1. Create `src/modules/my-module.js`
2. Export class: `export default class MyModule { constructor(omega) { ... } }` (the instance arrives in the constructor; never import one)
3. Import in `src/index.js`: `import MyModule from './modules/my-module.js'`
4. Add it to the `Omega` constructor as a plain property: `this.myModule = new MyModule(this)`
5. Update README.md
6. Run `npm run prepare`

## Modifying Configuration Defaults

1. Edit `_processConfiguration()` in `src/index.js`
2. Add to `defaults` object (e.g., `payment: { currency: 'USD', providers: {}, products: [] }`)
3. Document in README.md Configuration section

## Payment Configuration

The payment config is the brand's own, from `config/omega.json5`, under the same names on every surface:

- `payment.providers`: Stripe, PayPal, Chargebee, Coinbase (publishable keys / client IDs)
- `payment.products`: an array of `{ id, name, type, features: { <feature id>: value }, unitAmount, trial, paypal, stripe, chargebee }`. The usage bindings and the checkout read it
- `payment.currency`: what every `unitAmount` is in, each a whole number in its smallest unit ([config.md](../shared/config.md#amounts-of-money))
- `features`: the catalog that says what each feature is. A counted feature's value in a product is its limit for a month, `-1` for none ([config.md](../shared/config.md#the-features-catalog-features-and-a-products-values--647))
- Page code asks `omega.payment` for a plan, one of its prices, the currency and a price as text ([modules.md § Payment](modules.md#payment-paymentjs))

## Adding a Data Binding Action

1. Edit `_executeAction()` in `src/modules/bindings.js`
2. Add case for new action (e.g., `@class`)
3. Document in README.md Data Binding section
