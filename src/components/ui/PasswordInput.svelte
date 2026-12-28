<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements'
  import Icon from '../Icon.svelte'
  import { t } from '$lib/i18n/index.svelte'

  /**
   * A password field with its own show/hide button inside. Give it an `id` and
   * a separate `<label for>` (or an `aria-label`): wrapping it in a label would
   * make the button part of the name.
   */
  interface Props extends Omit<HTMLInputAttributes, 'type' | 'value'> {
    value: string
    /** Bindable, for two fields that show and hide together. */
    shown?: boolean
    invalid?: boolean
    input?: HTMLInputElement
  }

  let {
    value = $bindable(),
    shown = $bindable(false),
    input = $bindable(),
    invalid = false,
    ...rest
  }: Props = $props()
</script>

<div class="password">
  <input
    autocapitalize="off"
    spellcheck="false"
    {...rest}
    class="input"
    type={shown ? 'text' : 'password'}
    aria-invalid={invalid || undefined}
    bind:this={input}
    bind:value
  />
  <button
    type="button"
    class="eye"
    aria-label={t(shown ? 'vault.hide' : 'vault.show')}
    title={t(shown ? 'vault.hide' : 'vault.show')}
    onpointerdown={(e) => e.preventDefault()}
    onclick={() => (shown = !shown)}
  >
    <Icon name={shown ? 'eye-off' : 'eye'} size={16} />
  </button>
</div>

<style>
  .password {
    position: relative;
    flex: 1;
    width: 100%;
    min-width: 0;
  }

  .input {
    height: var(--field-h, calc(30px * var(--density)));
    padding-inline-end: calc(var(--field-h, 32px) + 4px);
  }

  .input[aria-invalid] {
    border-color: var(--danger);
  }

  /* Edge draws its own eye, which would sit next to this one. */
  .input::-ms-reveal {
    display: none;
  }

  .eye {
    position: absolute;
    inset-block: 1px;
    inset-inline-end: 1px;
    display: grid;
    place-items: center;
    width: var(--field-h, 32px);
    padding: 0;
    border: none;
    border-radius: var(--radius);
    background: none;
    color: var(--text-faint);
    cursor: pointer;
  }

  .eye:hover {
    color: var(--text);
  }
</style>
