/**
 * Whether a file waiting for its scheduled deletion may still be deleted by today's rules. A rule
 * that became more careful after the file was moved applies to it too. Works from the path alone,
 * with everything else assumed in favour of removing, so what it stops is certain to be stopped by
 * the place the file came from.
 */
import path from 'node:path';
import { ClassificationEngine } from '../classification/classification-engine.js';
import { isRemadeFolder } from '../classification/app-folders.js';

const RANK = { LOW: 1, REVIEW: 2, HIGH: 3, PROTECTED: 4 };

export function scheduleCheck(platformServices) {
  const engine = new ClassificationEngine({ platformServices });
  return (entry) => {
    if (!entry.originalPath) return true;
    const place = engine.classifyByPlace(entry.originalPath);
    if ((RANK[place.riskCategory] || 2) > (RANK[entry.riskCategory] || 2)) return false;
    if (entry.riskCategory !== 'REVIEW' || !['LOG', 'BUILD_OUTPUT'].includes(entry.artifactType)) return true;
    // A log or build output by its name only is no longer suggested (cleanup-suggestions.js)
    const folders = path.dirname(engine.placeOf(entry.originalPath)).split(/[\\/]/);
    return folders.some((f) => isRemadeFolder(f.toLowerCase()));
  };
}
