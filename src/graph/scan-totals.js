/**
 * What is still in place of the files a scan listed, for the header, the summary beside the map,
 * the map's root mark and the report: one count, so they agree after a move to the Quarantine and
 * after a file is put back. What the scan found stays in `scan` and in the scan history, unchanged.
 *
 * Listed and measured bytes are kept apart. A hardlinked file counts once across both: listed
 * links to one file are one, and a link whose bytes a measured folder already holds adds none.
 */
export function currentTotals(state) {
  const scan = state?.scan || {};
  const seen = new Set();
  let fileCount = 0;
  let listedBytes = 0;
  let movedCount = 0;
  for (const a of state?.artifacts || []) {
    if (a.quarantined) {
      movedCount += 1;
      continue;
    }
    fileCount += 1;
    const key = a.physicalInodeKey || a.canonicalPath;
    if (a.countedInMeasured || seen.has(key)) continue;
    seen.add(key);
    listedBytes += a.sizeBytes || 0;
  }
  return {
    fileCount,
    listedBytes,
    // Files in measured folders are never listed, so none of them can be moved
    measuredFileCount: scan.measuredFileCount || 0,
    measuredBytes: scan.measuredPhysicalBytes || 0,
    movedCount
  };
}
