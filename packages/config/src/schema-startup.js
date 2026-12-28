/**
 * Schema rules for the desktop target's `startup`: how a launch by the person behaves, how
 * one at login does, and what the log hides of a launch's arguments.
 */

const STARTUP_RULES = [
  {
    path:        'startup.mode',
    type:        'string',
    required:    false,
    enum:        ['normal', 'hidden'],
    description: 'normal = main window appears at launch; hidden = bakes LSUIElement=true on macOS (no dock, no Cmd+Tab).',
  },
  // ── the OTHER startup knob: what an OS LOGIN launch does ─────────────
  {
    path:        'startup.openAtLogin.enabled',
    type:        'boolean',
    required:    false,
    description: 'Whether the app registers with the OS to auto-launch at login. Unset reads as true.',
  },
  {
    path:        'startup.openAtLogin.mode',
    type:        'string',
    required:    false,
    enum:        ['normal', 'hidden'],
    description: 'How an AT-LOGIN launch behaves, independently of `startup.mode` (which owns user-direct launches). Unset reads as hidden, so a normal app still starts quietly at login and surfaces when the user opens it.',
  },
  {
    path:        'startup.privateFlags',
    type:        'array',
    itemType:    'string',
    itemMatch:   /^--?[a-z0-9][^=\s]*$/i,
    required:    false,
    description: "The flags whose value no log line may hold, each as it is typed, its dashes included and no value or `=` behind it (['--pair']): the log shows `***` in place of the value, and every other argument as it is. Unset hides none.",
  },
];

module.exports = { STARTUP_RULES };
