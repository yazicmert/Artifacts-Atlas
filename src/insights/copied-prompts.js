/**
 * Prompts that stand in two chats: one continued as another (a branch, or a chat an older version
 * went on with in a new file) begins with a copy of the first. It was asked once and its work was
 * done once, so the Network view counts it once, in one of them. What only the other chat went on
 * to do for it is that prompt's too. Pure.
 */

/** What tells the same prompt of the same app in another chat: when it was written, and its words. */
function nameOf(flow, i, linksOf) {
  const p = flow.prompts[i];
  if (typeof p.time !== 'number') return null;
  // Work shown without its prompt: the same files at the same moments
  const said = flow.unread ? linksOf(i).map((l) => `${l.path}@${l.time}`).join('|') : p.text;
  return said ? JSON.stringify([flow.app?.key ?? 'own', p.time, Boolean(flow.unread), said]) : null;
}

const linkName = (l) => JSON.stringify([l.path, l.kind, l.how, l.time, l.lines ?? null, l.change?.call ?? null]);
const callName = (c) => c.id ?? JSON.stringify([c.kind, c.time, c.changed, c.read]);
const skillName = (s) => JSON.stringify([s.name, s.via, s.time]);

function byTurn(list) {
  const map = new Map();
  for (const x of list || []) (map.get(x.turn) || map.set(x.turn, []).get(x.turn)).push(x);
  return map;
}

/**
 * @param {Array<object>} flows as buildPromptNetwork takes them
 * @returns {Array<object>} the same, in the same order: a flow with copies names them in `copies`
 *   (turn -> { nth, turn }, the flow and prompt they are a copy of), and keeps nothing of them
 *   but the prompt. The given flows are not changed.
 */
export function withoutCopies(flows) {
  const first = new Map();
  const out = flows.slice();
  const own = (nth) => (out[nth] === flows[nth] ? (out[nth] = { ...flows[nth], links: [...(flows[nth].links || [])], calls: [...(flows[nth].calls || [])], skillUses: [...(flows[nth].skillUses || [])] }) : out[nth]);
  flows.forEach((flow, nth) => {
    const links = byTurn(flow.links);
    const copies = new Map();
    (flow.prompts || []).forEach((_, i) => {
      const name = nameOf(flow, i, (turn) => links.get(turn) || []);
      if (name === null) return;
      const before = first.get(name);
      if (!before) first.set(name, { nth, turn: i });
      else if (before.nth !== nth) copies.set(i, before);
    });
    if (!copies.size) return;
    const mine = own(nth);
    mine.copies = copies;
    // A chat of another folder shows only its prompts that touched the project: those of its copy too
    for (const [turn, to] of copies) {
      const target = own(to.nth);
      if (target.onlyTurns && !target.onlyTurns.has(to.turn) && (!flow.onlyTurns || flow.onlyTurns.has(turn))) target.onlyTurns = new Set([...target.onlyTurns, to.turn]);
    }
    for (const [key, called] of [['links', linkName], ['calls', callName], ['skillUses', skillName]]) {
      const parts = byTurn(out[nth][key]);
      mine[key] = mine[key].filter((x) => !copies.has(x.turn));
      for (const [turn, to] of copies) {
        const target = own(to.nth);
        const known = new Set(target[key].filter((x) => x.turn === to.turn).map(called));
        // Only what this chat did for it apart from the first
        for (const x of parts.get(turn) || []) if (!known.has(called(x))) target[key].push({ ...x, turn: to.turn });
      }
    }
  });
  return out;
}
