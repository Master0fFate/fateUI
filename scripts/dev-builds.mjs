/**
 * Files can exist before a watch build empties its output directory, or while
 * another entry is still being written. Only a completed build is launchable.
 */
export function createDevelopmentBuildGate({ launch, invalidate, fail }) {
  const waiting = new Set(['renderer', 'main', 'preload']);
  let started = false;
  let failed = false;

  function complete(name) {
    if (failed || !waiting.delete(name) || waiting.size) return;
    const initial = !started;
    started = true;
    launch(initial ? null : name);
  }

  return {
    ready: () => !failed && waiting.size === 0,
    rendererReady: () => complete('renderer'),
    onEvent(name, event) {
      if (failed) return;
      if (event.code === 'BUNDLE_END') complete(name);
      if (event.code === 'BUNDLE_START' || event.code === 'ERROR') {
        waiting.add(name);
        invalidate();
        // Keep a working desktop open while the developer fixes a rebuild.
        if (event.code === 'ERROR' && !started) {
          failed = true;
          fail(event.error);
        }
      }
    },
  };
}
