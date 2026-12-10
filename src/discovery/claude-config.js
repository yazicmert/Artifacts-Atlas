/**
 * Claude Code's config folders and settings files in the home folder being read (the live
 * home, the sample or a folder named with --home): the folders of other accounts
 * (`~/.claude-<name>`, see PlatformServices.claudeConfigHomes) and the copies Claude Code
 * leaves of `~/.claude.json`: a backup, and a half-finished save (`.claude.json.tmp.<pid>.<hex>`)
 * when it stopped mid-write. The copies hold the same MCP server keys and account details as
 * the file itself; only their names are read, never their contents.
 */
import fs from 'node:fs';
import path from 'node:path';

export const CLAUDE_JSON_COPY = /^\.claude\.json\.(?:backup(?:\.\d+)?|tmp\.\d+\.[0-9a-f]+)$/i;

/** Data locations for the Claude Code adapter besides its own folder: [{ role, path }]. */
export function claudeConfigLocations(platformServices) {
  const out = platformServices
    .claudeConfigHomes()
    .slice(1)
    .map((dir) => ({ role: 'CLAUDE_CLI_HOME', path: dir }));
  let names = [];
  try {
    names = fs.readdirSync(platformServices.homeDir).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    if (!CLAUDE_JSON_COPY.test(name)) continue;
    const file = path.join(platformServices.homeDir, name);
    // Regular files only: a link is never followed
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    if (st && st.isFile()) out.push({ role: 'CLAUDE_CONFIG_COPY', path: file });
  }
  return out;
}
