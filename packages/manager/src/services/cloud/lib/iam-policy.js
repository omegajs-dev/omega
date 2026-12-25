/**
 * withRoles(): the one compare of a role grant, whether the policy is the project's or a
 * service account's own.
 */

/**
 * An IAM policy with every one of `roles` granted to `member`.
 *
 * @param {object} policy - The policy as Google holds it, left as it is
 * @param {string} member - e.g. `serviceAccount:<email>`
 * @param {string[]} roles
 * @returns {object|null} The policy to write, or null when it grants them all already
 */
function withRoles(policy, member, roles) {
  const bindings = (policy.bindings || []).map((binding) => ({ ...binding, members: [...(binding.members || [])] }));
  let missing = false;

  for (const role of roles) {
    let binding = bindings.find((b) => b.role === role);
    if (!binding) {
      binding = { role, members: [] };
      bindings.push(binding);
    }
    if (!binding.members.includes(member)) {
      binding.members.push(member);
      missing = true;
    }
  }

  return missing ? { ...policy, bindings } : null;
}

module.exports = { withRoles };
