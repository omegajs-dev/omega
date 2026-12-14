#!/usr/bin/env node
/**
 * An upstream for refresh/read-timeout.test.js that completes the MCP handshake
 * and never answers the tools/list read, staying alive meanwhile.
 *
 * It speaks the wire itself instead of running the SDK's Server: the test pins
 * WHICH bound fired, and loading the SDK can spend the whole handshake budget
 * under load, so the connect timeout would answer instead of the read one.
 *
 * Extra argv is accepted and ignored: the test passes a unique tag argument as
 * its pgrep handle for child-liveness checks.
 */

const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);

let buffered = '';

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;

  const lines = buffered.split('\n');
  buffered = lines.pop();

  for (const line of lines) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);

    // Anything else — the initialized notification, the tools/list read the
    // whole fixture exists to stall — goes unanswered.
    if (message.method !== 'initialize') continue;

    reply(message.id, {
      // The version the client asked for: it accepts nothing it did not offer.
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'stall-list-server', version: '1.0.0' },
    });
  }
});
