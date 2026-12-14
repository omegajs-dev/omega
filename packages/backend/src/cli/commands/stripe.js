const BaseCommand = require('./base-command');

class StripeCommand extends BaseCommand {
  async execute() {
    const forwarding = this.startStripeWebhookForwarding();

    // Up until Ctrl+C
    if (forwarding) return (await forwarding.closed).code;
  }
}

module.exports = StripeCommand;
