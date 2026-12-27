/**
 * Claude Code's background jobs (`claude agents`): ~/.claude/jobs/<id>/ holds the job's record
 * (its state, and a copy of the transcript it started from) and tmp/, the job's own temp folder,
 * which it uses instead of /tmp and "is cleaned up when the job is deleted" (read from the
 * published package). Packages a build fetched into it are checkouts it fetches again.
 */
const JOB_RECORD = /\/\.claude(?:-[^/]+)?\/jobs\/[^/]+\/(?!tmp$)[^/]+$/;
const JOB_TEMP = /\/\.claude(?:-[^/]+)?\/jobs\/[^/]+\/tmp\//;
const FETCHED_PACKAGE = /\/(?:sourcepackages\/checkouts|\.build\/checkouts|carthage\/checkouts|node_modules|pods)\//;

export const isJobRecord = (lowerPath) => JOB_RECORD.test(lowerPath);

/** For a '/'-separated lower-case path: whether it is in a background job's temp folder, and in a fetched package there. */
export function jobTempContext(lowerPath) {
  const at = lowerPath.search(JOB_TEMP);
  return at < 0 ? null : { dependency: FETCHED_PACKAGE.test(lowerPath.slice(at)) };
}
