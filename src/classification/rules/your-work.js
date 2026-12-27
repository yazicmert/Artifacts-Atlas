/** The person's own work, and what no rule knows. */
import { ArtifactType, ProvenanceConfidence, RiskCategory } from '../../models/entities.js';
import { label, originForRisk } from '../labels.js';

const { USER_CONTENT, UNKNOWN } = ArtifactType;
const { PROTECTED, HIGH, REVIEW } = RiskCategory;

const SOURCE_ENDINGS = new Set([
  '.swift', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rs', '.go', '.c', '.cpp', '.h', '.hpp', '.java', '.kt',
  '.rb', '.php', '.cs', '.html', '.css', '.scss', '.sql', '.sh', '.md'
]);

export const isSourceEnding = (ext) => SOURCE_ENDINGS.has(ext);

export function sourceCode({ file, path, ext }) {
  if (!isSourceEnding(ext) && !path.includes('/src/') && !path.includes('/sources/')) return null;
  const sessions = file.sessionIds.length;
  return {
    ...label(USER_CONTENT, PROTECTED,
      sessions > 1
        ? `Project source code or documentation modified across ${sessions} AI sessions. Protected from automated cleanup.`
        : 'Project source code or documentation file inside workspace. Protected from automated cleanup.',
      'Deleting source code or documentation causes immediate loss of application logic and project files.'),
    byExtension: !file.workspaceId
  };
}

const PROJECT_FILE = {
  [ProvenanceConfidence.VERIFIED]: [REVIEW, 'File in a project folder that an AI session created or changed. Kept for review because project files are your work, not the application\'s.'],
  [ProvenanceConfidence.INFERRED]: [REVIEW, 'File in a project folder that is likely related to this application. Kept for review because project files are your work.'],
  [ProvenanceConfidence.UNKNOWN]: [PROTECTED, 'File in one of your project folders that no session recorded. Your own work; protected from cleanup.']
};
const NAMED_BY_COMMAND = 'File in a project folder that a command a session ran names as its output, so likely made with the app. Only a write tool call is a record; project files are your work, so it stays protected.';

/**
 * Anything else in a project folder is the person's own work (images, documents, data). It is
 * protected without a recorded origin; what a session recorded can be reviewed but is never LOW.
 */
export function projectFile({ file }) {
  if (!file.workspaceId) return null;
  const [risk, explanation] = PROJECT_FILE[originForRisk(file)] || PROJECT_FILE.UNKNOWN;
  return label(USER_CONTENT, risk, file.provenanceBasis === 'SHELL_OUTPUT' ? NAMED_BY_COMMAND : explanation, 'Removing project files can lose work that exists nowhere else.');
}

export function notRecognised({ file }) {
  const isUnsure = originForRisk(file) === ProvenanceConfidence.UNKNOWN || file.sharedDependencyIndicators.length > 0;
  return label(UNKNOWN, isUnsure ? HIGH : REVIEW,
    'Unclassified file with insufficient structural markers to prove regenerability. Preserved as high-caution by default.',
    'Unknown impact; inspect file contents and provenance before moving to quarantine.');
}
