/** Not in TypeScript's DOM types yet, nor in every browser. */
interface CloseWatcher {
  onclose: (() => void) | null
  destroy(): void
}

/**
 * Lets the system's "back" (Android's gesture, mostly) close what is open on top
 * instead of leaving the page. Does nothing in browsers that cannot tell.
 * Returns the way to stop listening.
 */
export function onBack(close: () => void): () => void {
  const { CloseWatcher } = window as { CloseWatcher?: new () => CloseWatcher }
  if (!CloseWatcher) return () => {}
  const watcher = new CloseWatcher()
  watcher.onclose = close
  return () => watcher.destroy()
}
