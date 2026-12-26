/** Which adapter reads an application's records. Each is in a file of its own. */
import { ClaudeCodeAdapter } from './claude-adapter.js';
import { CodexAdapter } from './codex-adapter.js';
import { CursorAdapter, readCursorComposerIndex } from './cursor-adapter.js';
import { GenericMacOSAppAdapter } from './generic-adapter.js';
import { readRolloutStructure } from './rollout-structure.js';
import { readTranscriptStructure } from './transcript-structure.js';

export { ClaudeCodeAdapter, CodexAdapter, CursorAdapter, GenericMacOSAppAdapter, readCursorComposerIndex, readRolloutStructure, readTranscriptStructure };

export class AdapterRegistry {
  constructor() {
    this.specializedAdapters = [new ClaudeCodeAdapter(), new CursorAdapter(), new CodexAdapter()];
    this.fallbackAdapter = new GenericMacOSAppAdapter();
  }

  resolveAdapterForApp(appIdentity) {
    return this.specializedAdapters.find((adapter) => adapter.matches(appIdentity)) || this.fallbackAdapter;
  }

  getAdapterById(adapterId) {
    return this.specializedAdapters.find((adapter) => adapter.id === adapterId) || this.fallbackAdapter;
  }
}
