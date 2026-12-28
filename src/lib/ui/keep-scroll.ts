/** How far each scrolled area was, by name, for as long as the app is open. */
const positions = new Map<string, number>()

/** How long to wait for the content that makes an area tall enough again. */
const SETTLE_MS = 2000

/**
 * Remembers how far an element was scrolled when it went away, and puts it back
 * when it returns under the same name.
 *
 * A section draws in steps - its code, then its data - so the position is
 * applied as the content grows, and given up on as soon as the person scrolls.
 */
export function keepScroll(node: HTMLElement, name: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let observer: MutationObserver | undefined

  const settle = () => {
    clearTimeout(timer)
    observer?.disconnect()
    observer = undefined
  }

  const restore = (target: number) => {
    settle()
    if (target <= 0) return
    const apply = () => {
      node.scrollTop = target
      if (Math.abs(node.scrollTop - target) <= 1) settle()
    }
    observer = new MutationObserver(apply)
    observer.observe(node, { childList: true, subtree: true })
    timer = setTimeout(settle, SETTLE_MS)
    apply()
  }

  const onScroll = () => {
    // While it is being put back, a position cut short by missing content is not
    // where the person was.
    if (!observer) positions.set(name, node.scrollTop)
  }

  const GESTURES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
  node.addEventListener('scroll', onScroll, { passive: true })
  for (const type of GESTURES) node.addEventListener(type, settle, { passive: true })
  restore(positions.get(name) ?? 0)

  return {
    update(next: string) {
      if (next === name) return
      name = next
      restore(positions.get(name) ?? 0)
    },
    destroy() {
      settle()
      node.removeEventListener('scroll', onScroll)
      for (const type of GESTURES) node.removeEventListener(type, settle)
    },
  }
}
