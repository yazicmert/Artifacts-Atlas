/** What the window needs to start: it comes with the page (page.js) and is asked for again after a change. */
export function createWindowStart(atlas) {
  const { activeService, currentMode, settings, demoEnv, nativePicker, shell } = atlas;

  const windowStart = () => {
    const service = activeService();
    return {
      ...atlas.permissionsPayload(),
      arch: process.arch,
      systemPicker: nativePicker,
      // Started by ArtifactAtlas.exe, which has the jump list and the notification area
      windowsShell: shell.enabled,
      menuBar: settings.menuBar,
      checkEveryMinutes: settings.checkEveryMinutes,
      live: settings.live,
      liveLeft: atlas.liveLeft(),
      lastScheduledDeletion: atlas.takeScheduledDeletionNotice(),
      isDemoEnvironment: service.activeState.isDemoEnvironment,
      homeDir: service.platformServices.homeDir,
      quarantineVaultLocation: service.cleanupEngine.quarantineRoot,
      availableBundles: atlas.discoverAvailableBundles(),
      defaultWorkspacePath: currentMode() === 'demo' ? demoEnv().workspaceDir : '',
      activeState: atlas.stateForClient(service.activeState),
      quarantine: service.quarantineView()
    };
  };

  // The window opens a moment after the backend: meanwhile the list and the icons of its first
  // rows are read, one at a time so that the window's questions come in between
  const readAhead = () => {
    if (currentMode() !== 'live') return;
    const paths = atlas.discoverAvailableBundles().filter((b) => b.isKnownAIApp && !b.dataOnly).slice(0, 12).map((b) => b.bundlePath);
    const next = () => {
      if (!paths.length) return;
      atlas.cachedAppIcon(paths.shift());
      setImmediate(next);
    };
    next();
  };

  return { windowStart, readAhead };
}
