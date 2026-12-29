<script lang="ts">
  import { flushSync, onMount, tick, untrack } from 'svelte'
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right'
  import Eraser from '@lucide/svelte/icons/eraser'
  import Maximize from '@lucide/svelte/icons/maximize'
  import Minus from '@lucide/svelte/icons/minus'
  import MousePointer from '@lucide/svelte/icons/mouse-pointer-2'
  import Pencil from '@lucide/svelte/icons/pencil'
  import Plus from '@lucide/svelte/icons/plus'
  import Rectangle from '@lucide/svelte/icons/rectangle-horizontal'
  import Redo from '@lucide/svelte/icons/redo-2'
  import Trash from '@lucide/svelte/icons/trash-2'
  import Type from '@lucide/svelte/icons/type'
  import Undo from '@lucide/svelte/icons/undo-2'
  import {
    SKETCH_COLORS,
    SKETCH_FONT,
    SKETCH_WIDTHS,
    boundsOf,
    type Point,
    type SketchItem,
  } from '$lib/sketch/model'
  import { itemMarkup, strokePath } from '$lib/sketch/svg'
  import { SKETCH_TOOLS, SketchCanvas } from '$lib/sketch/canvas.svelte'
  import { sketcher } from '$lib/stores/sketcher.svelte'
  import { onBack } from '$lib/ui/back'
  import { focusables, portal } from '$lib/ui/portal'
  import { t } from '$lib/i18n/index.svelte'

  /** The full-screen canvas for the drawing in `sketcher`. */

  const coarse = matchMedia('(pointer: coarse)').matches
  const canvas = new SketchCanvas((text) => sketcher.commit(text), coarse)

  const TOOL_ICONS = {
    select: MousePointer,
    pen: Pencil,
    box: Rectangle,
    arrow: ArrowUpRight,
    text: Type,
    eraser: Eraser,
  }
  const WIDTH_NAMES = ['thin', 'medium', 'thick'] as const

  let root = $state<HTMLElement | null>(null)
  let stage = $state<HTMLElement | null>(null)
  let field = $state<HTMLTextAreaElement | null>(null)
  /** On a narrow screen colours and thickness are behind a button. */
  let styleOpen = $state(false)

  // The note is the truth: anything that changes it from outside lands here.
  $effect.pre(() => {
    const { source, readOnly } = sketcher
    untrack(() => {
      canvas.readOnly = readOnly
      canvas.load(source)
    })
  })

  let currentColor = $derived(canvas.selected?.color ?? canvas.color)
  let currentWidth = $derived(
    canvas.selected && 'width' in canvas.selected ? canvas.selected.width : canvas.width,
  )
  let grid = $derived.by(() => {
    const { x, y, zoom } = canvas.view
    const step = 24 * zoom * (zoom < 0.45 ? 4 : zoom < 0.9 ? 2 : 1)
    return `background-size: ${step}px ${step}px; background-position: ${x - step / 2}px ${y - step / 2}px`
  })

  /**
   * An item is only drawn again when it, or a box it is hooked to, is another
   * object: moving one box among hundreds touches that box and its arrows.
   */
  const drawn = new WeakMap<SketchItem, { deps: unknown[]; markup: string }>()
  function markup(item: SketchItem): string {
    const ends = item.kind === 'arrow' ? [item.from, item.to] : []
    const deps = ends.map((end) => ('box' in end ? canvas.index.get(end.box) : null))
    const known = drawn.get(item)
    if (known && known.deps.every((dep, i) => dep === deps[i])) return known.markup
    const fresh = itemMarkup(item, canvas.index)
    drawn.set(item, { deps, markup: fresh })
    return fresh
  }

  onMount(() => {
    const before = document.activeElement
    canvas.tool = canvas.readOnly || canvas.items.length > 0 ? 'select' : 'pen'
    root?.focus({ preventScroll: true })

    const observer = new ResizeObserver(() => {
      if (stage?.clientWidth) canvas.resize(stage.clientWidth, stage.clientHeight)
    })
    observer.observe(stage!)

    const stopListening = onBack(close)

    // Safari reports a trackpad pinch as its own event instead of ctrl + wheel.
    let pinch = 1
    const onPinch = (event: Event) => {
      event.preventDefault()
      const { scale, clientX, clientY } = event as Event & {
        scale: number
        clientX: number
        clientY: number
      }
      if (event.type === 'gesturechange' && !canvas.busy) {
        canvas.zoomTo((canvas.view.zoom * scale) / pinch, position({ clientX, clientY }))
      }
      pinch = event.type === 'gestureend' ? 1 : scale
    }
    for (const type of ['gesturestart', 'gesturechange', 'gestureend'])
      stage!.addEventListener(type, onPinch)

    return () => {
      observer.disconnect()
      stopListening()
      // Unless whoever opened it already put the focus somewhere better.
      const now = document.activeElement
      const free = !now || now === document.body || root?.contains(now)
      if (free && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  })

  function close() {
    canvas.endText()
    canvas.abort()
    sketcher.close()
  }

  // Typing happens in a real text field laid over the drawing.
  $effect(() => {
    if (canvas.editing === null) return
    const node = field
    if (!node) return
    node.focus({ preventScroll: true })
    node.setSelectionRange(node.value.length, node.value.length)
    return () => {
      // Back to the canvas, unless something else took the focus on purpose.
      void tick().then(() => {
        if (document.activeElement === document.body) root?.focus({ preventScroll: true })
      })
    }
  })

  function position(event: { clientX: number; clientY: number }): Point {
    const rect = stage!.getBoundingClientRect()
    return [event.clientX - rect.left, event.clientY - rect.top]
  }

  function onPointerDown(event: PointerEvent) {
    if (event.target === field || event.button === 2) return
    styleOpen = false
    try {
      stage?.setPointerCapture(event.pointerId)
    } catch {
      // Already up again: the drag will simply not be followed outside the window.
    }
    const handle = (event.target as Element).closest<SVGElement>('[data-handle]')?.dataset.handle
    canvas.down(event, position(event), handle)
  }

  function onPointerMove(event: PointerEvent) {
    const trail = event.getCoalescedEvents?.() ?? []
    canvas.move(event, position(event), trail.map(position))
  }

  function onPointerUp(event: PointerEvent) {
    canvas.up(event, position(event))
    // A phone only brings its keyboard up for a field focused within the tap.
    flushSync()
  }

  function onWheel(event: WheelEvent) {
    event.preventDefault()
    const line = event.deltaMode === 1 ? 16 : 1
    // Shift turns a plain wheel sideways; some systems do it by themselves.
    const sideways = event.shiftKey && event.deltaX === 0
    const dx = (sideways ? event.deltaY : event.deltaX) * line
    const dy = (sideways ? 0 : event.deltaY) * line
    canvas.wheel(position(event), dx, dy, event.ctrlKey || event.metaKey)
  }

  /**
   * Heard before anyone else, wherever the focus is: with the canvas open no key
   * belongs to the app behind it. Dialogs above it (an alarm) keep theirs.
   */
  function onKeydown(event: KeyboardEvent) {
    const target = event.target as Element | null
    const dialog = target?.closest?.('[role="dialog"], [role="alertdialog"]')
    if (dialog && dialog !== root) return
    event.stopPropagation()

    if (canvas.editing !== null) {
      // Enter also confirms a word being composed, in Japanese for one.
      if (event.isComposing) return
      const from = canvas.selected
      const done = event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey && !coarse)
      if (done || event.key === 'Tab') {
        event.preventDefault()
        canvas.endText()
        if (!done && !event.shiftKey && from?.kind === 'box') linkFrom(from.id)
      }
      return
    }

    if (event.key === 'Tab') {
      onTab(event)
      return
    }
    // A button that has the focus is pressed with these.
    const onButton = target instanceof HTMLButtonElement
    if (onButton && (event.key === 'Enter' || event.key === ' ')) return
    if (event.key === ' ') {
      event.preventDefault()
      canvas.spaceHeld = true
      return
    }
    if (canvas.key(event)) {
      event.preventDefault()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    // The app's own shortcuts would act on the note behind; copying and such are the browser's.
    if ((event.ctrlKey || event.metaKey) && /^[knd,\\f]$/i.test(event.key)) event.preventDefault()
  }

  /** The box as it is now: typing in it made a new object. */
  function linkFrom(id: number) {
    const box = canvas.index.get(id)
    if (box?.kind === 'box') canvas.addLinked(box, 'right')
  }

  function onTab(event: KeyboardEvent) {
    if (!root) return
    const box = canvas.selected
    if (box?.kind === 'box' && !event.shiftKey && document.activeElement === root && !canvas.readOnly) {
      event.preventDefault()
      canvas.addLinked(box, 'right')
      return
    }
    // The focus goes round inside the canvas.
    const items = focusables(root)
    const at = items.indexOf(document.activeElement as HTMLElement)
    const next = items[(at + (event.shiftKey ? -1 : 1) + items.length) % items.length]
    event.preventDefault()
    ;(at < 0 && event.shiftKey ? items.at(-1) : next)?.focus()
  }

  /**
   * After a click (not a key press) on a button the focus goes back to the
   * canvas, so that its keys work and no ring is left around the button.
   */
  function onButtonClick(event: MouseEvent) {
    // Closing it was one of the buttons: by now the focus is back in the note.
    if (!sketcher.open || event.detail === 0 || canvas.editing !== null) return
    if ((event.target as Element).closest('button')) root?.focus({ preventScroll: true })
  }
</script>

<svelte:window
  onkeydowncapture={onKeydown}
  onkeyup={(event) => {
    if (event.key === ' ') canvas.spaceHeld = false
  }}
  onblur={() => (canvas.spaceHeld = false)}
  onvisibilitychangecapture={() => canvas.flush()}
/>

{#snippet halo(item: SketchItem, soft: boolean)}
  <rect
    class="halo"
    class:halo--soft={soft}
    {...canvas.onScreen(boundsOf(item, canvas.index), 4)}
    rx={item.kind === 'box' ? 10 * canvas.view.zoom + 4 : 6}
  />
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="canvas"
  data-testid="sketch-editor"
  bind:this={root}
  use:portal
  role="dialog"
  tabindex="-1"
  aria-modal="true"
  aria-label={t('sketch.canvas')}
  onclick={onButtonClick}
>
  <!-- The drawing reads left to right in every language; only the bars turn around. -->
  <div
    class="stage"
    class:stage--grab={canvas.spaceHeld || canvas.readOnly}
    class:stage--panning={canvas.panning}
    data-tool={canvas.tool}
    dir="ltr"
    role="presentation"
    bind:this={stage}
    style={grid}
    onmousedown={(event) => {
      if (event.target !== field) event.preventDefault()
    }}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={(event) => canvas.cancel(event)}
    oncontextmenu={(event) => {
      // Holding a finger or a stylus still is not asking for a menu.
      if (event.target !== field) event.preventDefault()
    }}
    onwheel={onWheel}
  >
    <svg class="paper" direction="ltr" font-family={SKETCH_FONT} aria-hidden="true">
      <g transform="translate({canvas.view.x} {canvas.view.y}) scale({canvas.view.zoom})">
        {#each canvas.items as item (item.id)}
          <g
            class="sketch-{item.color}"
            class:gone={canvas.erasing.has(item.id)}
            class:typing={canvas.editing === item.id}
            data-item={item.kind}
          >
            <!-- Safe by construction: numbers, fixed names and escaped words. See sketch/svg.ts. -->
            <!-- eslint-disable-next-line svelte/no-at-html-tags -->
            {@html markup(item)}
          </g>
        {/each}
        {#if canvas.ink}
          <g class="sketch-{canvas.color}">
            <path class="sketch-line" stroke-width={canvas.width} d={strokePath(canvas.ink)} />
          </g>
        {/if}
      </g>

      {#each canvas.selection as id (id)}
        {@const item = canvas.index.get(id)}
        {#if item}{@render halo(item, false)}{/if}
      {/each}
      {#if canvas.target !== null && canvas.index.has(canvas.target)}
        {@render halo(canvas.index.get(canvas.target)!, true)}
      {/if}
      {#if canvas.marquee}
        {@const [left, top, right, bottom] = canvas.marquee}
        <rect class="halo halo--soft" x={left} y={top} width={right - left} height={bottom - top} rx="3" />
      {/if}

      {#if canvas.ports.length > 0 && canvas.selected}
        {@const box = canvas.onScreen(boundsOf(canvas.selected, canvas.index))}
        {@const reach = coarse ? 20 : 13}
        {#if canvas.editing === null}
          {@const [x, y] = [box.x + box.width, box.y + box.height]}
          <rect class="knob" x={x - 1} y={y - 1} width="9" height="9" rx="2.5" />
          <rect
            class="handle handle--resize"
            data-handle="resize"
            x={x - 8}
            y={y - 8}
            width={reach * 1.7}
            height={reach * 1.7}
          />
        {/if}
        {#each canvas.ports as port (port.side)}
          <circle class="knob" cx={port.x} cy={port.y} r="8.5" />
          <path class="plus" d="M{port.x - 3.5} {port.y}h7M{port.x} {port.y - 3.5}v7" />
          <circle class="handle" data-handle={port.side} cx={port.x} cy={port.y} r={reach}>
            <title>{t('sketch.link')}</title>
          </circle>
        {/each}
      {/if}
    </svg>

    {#if canvas.textFrame}
      {@const { x, y, width, height, font, item } = canvas.textFrame}
      <textarea
        class="field"
        class:field--box={item.kind === 'box'}
        aria-label={t('sketch.tools.text')}
        spellcheck="false"
        bind:this={field}
        value={item.text}
        style:left="{x}px"
        style:top="{y}px"
        style:width="{width}px"
        style:height="{height}px"
        style:font-size="{font.size * canvas.view.zoom}px"
        style:line-height={font.line / font.size}
        style:font-family={SKETCH_FONT}
        style:color={item.kind === 'label' && item.color !== 'ink' ? `var(--sketch-${item.color})` : null}
        oninput={(event) => canvas.type(event.currentTarget.value)}
        onblur={() => canvas.endText()}></textarea>
    {/if}

    {#if canvas.items.length === 0 && !canvas.busy}
      <div class="hint">
        <strong>{t(canvas.readOnly ? 'sketch.blank' : 'sketch.anything')}</strong>
        {#if !canvas.readOnly}<span>{t('sketch.hint')}</span>{/if}
      </div>
    {/if}
  </div>

  <div class="top">
    <div class="panel">
      <button class="done" data-testid="sketch-done" onclick={close}>{t('sketch.done')}</button>
    </div>
    <div class="panel">
      {#if !canvas.readOnly}
        {#if canvas.selection.size > 0 && canvas.editing === null}
          <button
            aria-label={t('common.delete')}
            title={t('common.delete')}
            onclick={() => canvas.removeSelected()}
          >
            <Trash size={18} />
          </button>
        {/if}
        <button
          aria-label={t('toast.undo')}
          title={t('toast.undo')}
          disabled={!canvas.canUndo}
          onclick={() => canvas.undo()}
        >
          <Undo size={18} />
        </button>
        <button
          aria-label={t('sketch.redo')}
          title={t('sketch.redo')}
          disabled={!canvas.canRedo}
          onclick={() => canvas.redo()}
        >
          <Redo size={18} />
        </button>
        <span class="rule wide"></span>
      {/if}
      <button
        class="wide"
        aria-label={t('sketch.zoomOut')}
        title={t('sketch.zoomOut')}
        onclick={() => canvas.zoomTo(canvas.view.zoom / 1.25)}
      >
        <Minus size={18} />
      </button>
      <button
        class="wide percent numeric"
        aria-label={t('sketch.actualSize')}
        title={t('sketch.actualSize')}
        onclick={() => canvas.zoomTo(1)}
      >
        {Math.round(canvas.view.zoom * 100)}%
      </button>
      <button
        class="wide"
        aria-label={t('sketch.zoomIn')}
        title={t('sketch.zoomIn')}
        onclick={() => canvas.zoomTo(canvas.view.zoom * 1.25)}
      >
        <Plus size={18} />
      </button>
      <button aria-label={t('sketch.fit')} title="{t('sketch.fit')} (0)" onclick={() => canvas.fit()}>
        <Maximize size={18} />
      </button>
    </div>
  </div>

  {#if !canvas.readOnly}
    <div class="bottom">
      <div class="panel" role="toolbar" aria-label={t('sketch.canvas')}>
        {#each SKETCH_TOOLS as tool, i (tool)}
          {@const ToolIcon = TOOL_ICONS[tool]}
          <button
            data-tool={tool}
            aria-label={t(`sketch.tools.${tool}`)}
            title="{t(`sketch.tools.${tool}`)} ({i + 1})"
            aria-pressed={canvas.tool === tool}
            onclick={() => canvas.pick(tool)}
          >
            <ToolIcon size={18} />
          </button>
        {/each}
        <span class="rule narrow"></span>
        <button
          class="swatch narrow sketch-{currentColor}"
          aria-label={t('sketch.style')}
          title={t('sketch.style')}
          aria-expanded={styleOpen}
          onclick={() => (styleOpen = !styleOpen)}
        ></button>
      </div>
      <div class="panel styles" class:styles--open={styleOpen} role="group" aria-label={t('sketch.style')}>
        {#each SKETCH_COLORS as color (color)}
          <button
            class="swatch sketch-{color}"
            data-color={color}
            aria-label={t(`sketch.colors.${color}`)}
            title={t(`sketch.colors.${color}`)}
            aria-pressed={currentColor === color}
            onclick={() => canvas.setColor(color)}
          ></button>
        {/each}
        <span class="rule"></span>
        {#each SKETCH_WIDTHS as width, i (width)}
          <button
            class="thickness"
            data-width={width}
            style:--thickness="{width}px"
            aria-label={t(`sketch.widths.${WIDTH_NAMES[i]!}`)}
            title={t(`sketch.widths.${WIDTH_NAMES[i]!}`)}
            aria-pressed={currentWidth === width}
            onclick={() => canvas.setWidth(width)}
          ></button>
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  .canvas {
    position: fixed;
    inset: 0;
    /* Over the app and its dialogs; under menus, messages and ringing alarms. */
    z-index: 70;
    background: var(--bg-2);
    user-select: none;
    -webkit-user-select: none;
  }

  .canvas:focus {
    outline: none;
  }

  .stage {
    position: absolute;
    inset: 0;
    overflow: hidden;
    touch-action: none;
    background-image: radial-gradient(circle, var(--border-strong) 1px, transparent 1.3px);
  }

  .stage[data-tool='pen'],
  .stage[data-tool='box'],
  .stage[data-tool='arrow'],
  .stage[data-tool='eraser'] {
    cursor: crosshair;
  }

  .stage[data-tool='text'] {
    cursor: text;
  }

  .stage--grab {
    cursor: grab;
  }

  .stage.stage--panning {
    cursor: grabbing;
  }

  .paper {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  .gone {
    opacity: 0.22;
  }

  .typing :global(.sketch-words) {
    opacity: 0;
  }

  .halo {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.5;
    pointer-events: none;
  }

  .halo--soft {
    fill: color-mix(in oklab, var(--accent) 12%, transparent);
  }

  .knob {
    fill: var(--surface);
    stroke: var(--accent);
    stroke-width: 1.5;
  }

  .plus {
    stroke: var(--accent);
    stroke-width: 1.75;
    stroke-linecap: round;
  }

  .handle {
    fill: transparent;
    cursor: pointer;
  }

  .handle--resize {
    cursor: nwse-resize;
  }

  .field {
    position: absolute;
    margin: 0;
    padding: 0;
    border: 0;
    outline: 0;
    resize: none;
    overflow: hidden;
    background: none;
    color: var(--text);
    caret-color: var(--accent);
    white-space: pre;
    user-select: text;
    -webkit-user-select: text;
  }

  .field--box {
    text-align: center;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .hint {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: var(--space-1);
    padding: var(--space-6);
    color: var(--text-dim);
    text-align: center;
    pointer-events: none;
  }

  .hint strong {
    color: var(--text);
    font-size: var(--text-lg);
  }

  .top {
    position: absolute;
    inset-block-start: max(var(--space-3), env(safe-area-inset-top));
    inset-inline: var(--space-3);
    display: flex;
    justify-content: space-between;
    gap: var(--space-2);
    pointer-events: none;
  }

  .bottom {
    position: absolute;
    inset-block-end: max(var(--space-3), env(safe-area-inset-bottom));
    inset-inline: 0;
    display: flex;
    justify-content: center;
    gap: var(--space-2);
    pointer-events: none;
  }

  .panel {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--surface);
    box-shadow: var(--shadow-2);
    pointer-events: auto;
  }

  .panel button {
    display: grid;
    place-items: center;
    min-width: 40px;
    height: 40px;
    padding: 0;
    border: 0;
    border-radius: var(--radius);
    background: none;
    color: var(--text-dim);
    font: inherit;
    cursor: pointer;
  }

  .panel button:hover {
    background: var(--surface-3);
    color: var(--text);
  }

  .panel button[aria-pressed='true'] {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .panel button:disabled {
    opacity: 0.35;
    pointer-events: none;
  }

  .panel .done {
    padding: 0 var(--space-4);
    background: var(--accent);
    color: var(--accent-contrast);
    font-weight: 600;
  }

  .panel .done:hover {
    background: var(--accent-hover);
    color: var(--accent-contrast);
  }

  .panel .percent {
    min-width: 52px;
    font-size: var(--text-sm);
  }

  .rule {
    align-self: stretch;
    width: 1px;
    margin: 6px 4px;
    background: var(--border);
  }

  .panel .swatch,
  .panel .thickness {
    min-width: 34px;
  }

  .swatch::before {
    content: '';
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: currentColor;
  }

  /* The button keeps its own colour, which is what it is for. */
  .panel .swatch.sketch-ink,
  .panel .swatch.sketch-ink:hover {
    color: var(--text);
  }
  .panel .swatch.sketch-red {
    color: var(--sketch-red);
  }
  .panel .swatch.sketch-amber {
    color: var(--sketch-amber);
  }
  .panel .swatch.sketch-green {
    color: var(--sketch-green);
  }
  .panel .swatch.sketch-blue {
    color: var(--sketch-blue);
  }
  .panel .swatch.sketch-violet {
    color: var(--sketch-violet);
  }

  .panel .swatch[aria-pressed='true'] {
    background: none;
    box-shadow: inset 0 0 0 2px currentColor;
  }

  .thickness::before {
    content: '';
    width: 20px;
    height: var(--thickness);
    border-radius: 9px;
    background: currentColor;
  }

  @media (min-width: 760px) {
    .narrow {
      display: none !important;
    }
  }

  @media (max-width: 759px) {
    .wide {
      display: none !important;
    }

    .bottom {
      flex-direction: column-reverse;
      align-items: center;
    }

    .styles:not(.styles--open) {
      display: none;
    }

    .panel button {
      min-width: 44px;
      height: 44px;
    }

    .panel .swatch,
    .panel .thickness {
      min-width: 35px;
    }
  }
</style>
