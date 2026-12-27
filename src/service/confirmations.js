/**
 * What the user is about to confirm: a list bound to a token, used once and only within ten
 * minutes of the list they saw.
 */
import crypto from 'node:crypto';

const VALID_MS = 10 * 60 * 1000;

/** A confirmation of exactly these ids, or null when there is nothing to confirm. `bound`: what else it stands for. */
export function confirmationFor(kind, unsortedIds, { now, bound = {} }) {
  if (!unsortedIds.length) return null;
  const ids = unsortedIds.toSorted();
  const hash = crypto.createHash('sha256').update([...Object.values(bound), ...ids].join('\n')).digest('hex');
  return { token: `${kind}_${hash.slice(0, 24)}`, ids, ...bound, preparedAt: now };
}

/** The confirmation the service holds under this name, when the token is its own; it is used up. */
export function takeConfirmed(service, name, token, now) {
  const pending = service[name];
  if (!pending || !token || token !== pending.token || now - pending.preparedAt > VALID_MS) return null;
  service[name] = null;
  return pending;
}
