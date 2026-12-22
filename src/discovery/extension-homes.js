/**
 * The folders some AI extensions of an editor keep their sessions in, outside the editor
 * (`~/.claude`, `~/.codex`, `~/.cline`, …). A scan of the editor reads them only when the user
 * added them to it; then they are read as a scan of that tool reads them, without the data of a
 * separate desktop app of the same company (Claude's or ChatGPT's own folders).
 */
import path from 'node:path';
import { KNOWN_APP_PROFILES, listKnownApplicationsWithData, profileDisplayName } from './app-footprint.js';
import { aiExtensionsIn } from './editor-extensions.js';

/** Folders of the company's desktop app, not of the extension or its command line. */
const DESKTOP_APP_ROLES = new Set(['APP_SUPPORT', 'LOGS', 'CACHES']);

/**
 * The extensions an application's data folders hold that keep sessions elsewhere, where that
 * place has data: [{ key, name, app, profileId, folder }]. Folder names only; nothing is opened.
 */
export function extensionHomesFor(application, platformServices) {
  if (!application) return [];
  const own = (application.knownDataDirectories || []).filter((d) => !d.extensionKey).map((d) => d.path);
  const wanted = aiExtensionsIn(own).filter((e) => e.elsewhere);
  if (!wanted.length) return [];
  const withData = new Map(listKnownApplicationsWithData({ platformServices }).map((k) => [k.profileId, k]));
  return wanted
    .filter((e) => withData.has(e.elsewhere))
    .map((e) => ({ key: e.key, name: e.name, app: withData.get(e.elsewhere).name, profileId: e.elsewhere, folder: withData.get(e.elsewhere).location }));
}

/** How one of them is read: its adapter, the application it is read as, and its folders. */
export function readingOfExtensionHome(home, { application, adapterRegistry, platformServices }) {
  const profile = KNOWN_APP_PROFILES.find((p) => p.id === home.profileId);
  const name = profileDisplayName(profile);
  const adapter = adapterRegistry.resolveAdapterForApp({ name, bundleId: null, bundlePath: null });
  const dirs = new Map();
  const add = (role, p) => {
    const full = path.resolve(p);
    if (!dirs.has(full)) dirs.set(full, { role, path: full, extensionKey: home.key, ownerName: home.name });
  };
  if (adapter !== adapterRegistry.fallbackAdapter) {
    for (const d of adapter.getCandidateDataDirectories({ name, bundleId: null, bundlePath: null, platformServices })) {
      if (!DESKTOP_APP_ROLES.has(d.role)) add(d.role, d.path);
    }
  }
  for (const rel of profile.extraLocations) add('KNOWN_APP_LOCATION', path.join(platformServices.homeDir, rel));
  const directories = [...dirs.values()];
  return {
    adapter,
    directories,
    // The sessions belong to the scanned editor; definitions are found by the tool's own name
    application: { ...application, name, bundleId: null, adapterId: adapter.id, knownDataDirectories: directories }
  };
}
