/**
 * The rules that say what a file is, by its place, its origin and its links and never by its
 * ending alone. They are asked in this order, and the first that knows the file gives it its label.
 */
import { editorFileKind } from './editor-paths.js';
import { jobTempContext } from './job-folders.js';
import { appState, generatedImage, keptByPerson, plugin, sessionRecord } from './rules/app-folder.js';
import { editorFile, replacedExtension } from './rules/editors.js';
import { buildOutput, cacheFile, checkpoint, jobTempFile, logFile, modelData, temporaryFile, windowState } from './rules/made-by-tools.js';
import { checkpointRepository, claudeSettingsCopy, configuration, credentials, gitMetadata } from './rules/not-to-touch.js';
import { notRecognised, projectFile, sourceCode } from './rules/your-work.js';

const RULES = [
  checkpointRepository,
  gitMetadata,
  credentials,
  claudeSettingsCopy,
  editorFile,
  replacedExtension,
  jobTempFile,
  configuration,
  sessionRecord,
  keptByPerson,
  plugin,
  generatedImage,
  appState,
  checkpoint,
  modelData,
  buildOutput,
  cacheFile,
  logFile,
  temporaryFile,
  windowState,
  sourceCode,
  projectFile,
  notRecognised
];

/** `place` is the file's '/'-separated path below the home folder (ClassificationEngine.placeOf). */
export function labelByContext(file, place, replacedExtensionFolders = []) {
  const path = place.toLowerCase();
  const facts = {
    file,
    place,
    path,
    name: file.name.toLowerCase(),
    ext: file.extension.toLowerCase(),
    isShared: file.sharedDependencyIndicators.length > 0 || file.sessionIds.length > 1,
    editorKind: editorFileKind(path),
    jobTemp: jobTempContext(path),
    replacedExtensionFolders
  };
  for (const rule of RULES) {
    const found = rule(facts);
    if (found) return found;
  }
}
