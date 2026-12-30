/**
 * Schema rule for the brand's `git` section: how large one file of a commit may be. The
 * manager's `omega shrink` reads it, which a git hook starts ahead of each commit.
 */

const GIT_RULES = [
  {
    path:        'git.maxFileMb',
    type:        'integer',
    required:    false,
    nullable:    false,
    min:         1,
    default:     1,
    description: 'How many MB one file of a commit may weigh, 1 MB being 1,000,000 bytes. A commit with a larger one is stopped, and the message says what to do instead. Text does not count. Default 1. A brand that keeps larger files in its repo writes the number it needs, and a company writes one for all its brands.',
  },
];

module.exports = { GIT_RULES };
