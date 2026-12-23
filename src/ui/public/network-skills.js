/**
 * Skills in the Network view: which prompts used a skill, how it was started, and the files that
 * changed after it (src/insights/network-skills.js). Words only, from what the window has. It
 * says "after", never "because of", counts and does not grade.
 */
export const SKILL_ROWS = 12;

const TIMES = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n.toLocaleString('en-US')} times`);

/** How the uses began, the most frequent first: "called by the app 3 times, chosen in a prompt once". */
export function wayText(ways, { counts = true } = {}) {
  const words = {
    typed: 'chosen in a prompt',
    tool: 'called by the app',
    read: 'its SKILL.md read by the app',
    shell: 'its SKILL.md read by a command (likely)'
  };
  return Object.entries(ways)
    .filter(([way, n]) => n > 0 && words[way])
    .sort((a, b) => b[1] - a[1])
    .map(([way, n]) => (counts ? `${words[way]} ${TIMES(n)}` : words[way]))
    .join(', ');
}

/** What the row of a skill says. */
export function skillNote(net, skill, plural) {
  return [
    `Used ${TIMES(skill.uses)}`,
    skill.promptCount === skill.uses ? '' : `in ${plural(skill.promptCount, 'prompt')}`,
    net.projectId ? '' : skill.places.map((p) => p.name).filter(Boolean).slice(0, 3).join(', ') + (skill.places.length > 3 ? ` and ${skill.places.length - 3} more` : ''),
    skill.files ? `${plural(skill.files, 'file')} changed after it` : 'no file changed after it'
  ].filter(Boolean).join(' · ');
}

/** The skill's page in two sentences: how it was started, and what followed. */
export function skillSummary(skill, plural) {
  const how = wayText(skill.ways);
  const by = skill.subagent ? `, ${skill.subagent === skill.uses ? (skill.uses === 1 ? 'by a subagent' : 'all by subagents') : `${TIMES(skill.subagent)} by a subagent`}` : '';
  const after = skill.changing
    ? `Files changed after it in ${skill.changing === skill.promptCount ? (skill.promptCount === 1 ? 'that prompt' : `all ${skill.promptCount} prompts`) : `${skill.changing} of ${plural(skill.promptCount, 'prompt')}`}, ${plural(skill.files, 'file')} in all.`
    : `No file is recorded to have changed after it in ${skill.promptCount === 1 ? 'that prompt' : 'those prompts'}.`;
  return `${how[0].toUpperCase()}${how.slice(1)}${by}. ${after}`;
}

/** Of one prompt: how it used the skill. */
export const useNote = (use) => [wayText(use.ways, { counts: use.uses > 1 }), use.subagent ? 'by a subagent' : ''].filter(Boolean).join(', ');
