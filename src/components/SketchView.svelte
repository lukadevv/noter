<script lang="ts">
  import Icon from './Icon.svelte'
  import { sketchMarkup } from '$lib/sketch/svg'
  import { t } from '$lib/i18n/index.svelte'

  /** A drawing at rest: the whole of it, framed to fit. A way into the canvas when `onopen` is given. */
  interface Props {
    source: string
    readOnly?: boolean
    onopen?: () => void
  }

  let { source, readOnly = false, onopen }: Props = $props()

  let markup = $derived(sketchMarkup(source))
</script>

{#snippet drawing()}
  {#if markup}
    <!-- Safe by construction: numbers, fixed names and escaped words. See sketch/svg.ts. -->
    <!-- eslint-disable-next-line svelte/no-at-html-tags -->
    {@html markup}
  {:else}
    <span class="empty faint">
      <Icon name="pencil" size={20} />
      {t(readOnly || !onopen ? 'sketch.blank' : 'sketch.start')}
    </span>
  {/if}
{/snippet}

{#if onopen}
  <button class="view view--open" data-testid="sketch-open" aria-label={t('sketch.open')} onclick={onopen}>
    {@render drawing()}
  </button>
{:else}
  <div class="view">{@render drawing()}</div>
{/if}

<style>
  .view {
    position: relative;
    display: block;
    width: 100%;
    padding: 0;
    overflow: hidden;
    border: 0;
    border-radius: var(--radius);
    background: var(--bg-2);
    color: inherit;
    font: inherit;
    text-align: center;
  }

  .view--open {
    cursor: pointer;
  }

  .empty {
    display: grid;
    justify-items: center;
    gap: var(--space-2);
    padding: var(--space-6) var(--space-4);
  }
</style>
