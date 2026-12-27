/** Where a skill was fetched from, as it may be shown: no user name, password or token, no query or fragment. */
import path from 'node:path';

const SCP_ADDRESS = /^[^@/\s]+@([^:/\s]+):(.+)$/; // git@host:owner/repo.git
const FETCHED_BY = /^(https?|ssh|git|git\+ssh|git\+https):$/;

const isGitHub = (address) => address?.host === 'github.com';

/** GitHub addresses become `owner/repo`; null for what is no address of a repository. */
export function cleanSourceAddress(raw) {
  if (typeof raw !== 'string') return null;
  const given = raw.trim().replace(SCP_ADDRESS, 'https://$1/$2');
  if (/^[\w.-]+\/[\w.-]+$/.test(given)) {
    const repo = given.replace(/\.git$/, '');
    return { host: 'github.com', repo, label: repo };
  }
  let url;
  let folders;
  try {
    url = new URL(given);
    folders = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!FETCHED_BY.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase();
  const parts = folders.replace(/\.git$/, '').split('/').filter(Boolean).slice(0, 4);
  const repo = parts.slice(0, 2).join('/');
  return { host, repo: repo || null, label: host === 'github.com' && parts.length >= 2 ? repo : [host, ...parts].join('/') };
}

/** The `origin` a Git configuration names, or null. */
export function originOf(gitConfig) {
  const origin = /\[remote "origin"\][^[]*?\n\s*url\s*=\s*(\S+)/.exec(gitConfig || '');
  return origin ? cleanSourceAddress(origin[1]) : null;
}

/** A source by its Git address: `{ kind, label }`. */
export const sourceOfAddress = (address) => ({ kind: isGitHub(address) ? 'github' : 'git', label: address.label });

/** The source of a plugin marketplace, from its entry in Claude Code's list; its label null where it says none. */
export function marketplaceSource(entry) {
  const { source, repo, url, path: folder } = Object(Object(entry).source);
  const kind = String(source || '').toLowerCase();
  if (kind === 'github' && typeof repo === 'string') return { kind, label: cleanSourceAddress(repo)?.label ?? null };
  if ((kind === 'git' || kind === 'url') && typeof url === 'string') {
    const address = cleanSourceAddress(url);
    return { kind: isGitHub(address) ? 'github' : kind, label: address?.label ?? null };
  }
  if (kind === 'directory' || kind === 'file') return { kind: 'local', label: typeof folder === 'string' ? `Local folder ${path.basename(folder)}` : 'Local folder' };
  return { kind: 'unknown', label: null };
}
