/** What any suite's page function waits with and watches by. Nothing here replaces the thing it watches. */

/** Let every step already due in the page run. */
export const turn = () => new Promise((resolve) => { setTimeout(resolve, 0); });

/** Wait until <holds> answers true. */
export async function until(holds) {
  while (!holds()) await turn();
}

/** The arguments of every call of `target[name]` from now on, each call still made. */
export function callsOf(target, name) {
  const calls = [];
  const real = target[name];
  target[name] = function (...args) {
    calls.push(args);
    return real.apply(this, args);
  };
  return calls;
}
