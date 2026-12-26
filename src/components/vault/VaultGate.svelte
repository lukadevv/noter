<script lang="ts">
  import Icon from '../Icon.svelte'
  import PasswordInput from '../ui/PasswordInput.svelte'
  import { secrets } from '$lib/secrets/store.svelte'
  import { strengthOf } from '$lib/secrets/generate'
  import { t } from '$lib/i18n/index.svelte'

  /** First run creates the vault; afterwards this is the unlock screen. */
  let creating = $derived(secrets.metaLoaded && !secrets.meta)

  let password = $state('')
  let confirm = $state('')
  let acknowledged = $state(false)
  let show = $state(false)
  let busy = $state(false)
  let error = $state('')
  let field = $state<HTMLInputElement>()

  let strength = $derived(strengthOf(password))
  let canCreate = $derived(
    password.length >= 10 && password === confirm && acknowledged && strength.level !== 'weak',
  )

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    error = ''
    busy = true
    try {
      if (creating) {
        if (!canCreate) return
        await secrets.setup(password)
      } else if (!(await secrets.unlock(password))) {
        error = t('vault.wrongPassword')
        password = ''
        field?.focus()
        return
      }
      password = ''
      confirm = ''
    } finally {
      busy = false
    }
  }
</script>

<div class="gate">
  <div class="card surface enter">
    <div class="badge"><Icon name={creating ? 'shield' : 'lock-keyhole'} size={26} /></div>
    <h1>{t(creating ? 'vault.setupTitle' : 'vault.lockedTitle')}</h1>
    <p class="lead">{t(creating ? 'vault.setupBody' : 'vault.lockedBody')}</p>

    <form class="form" onsubmit={submit}>
      <!-- Password managers file a password under a name; this gives them one. -->
      <input type="text" name="username" autocomplete="username" value="Noter" hidden readonly />
      <div class="field">
        <label for="vault-password">{t('vault.masterPassword')}</label>
        <PasswordInput
          id="vault-password"
          autocomplete={creating ? 'new-password' : 'current-password'}
          data-testid="vault-password"
          autofocus={!creating && matchMedia('(hover: hover)').matches}
          aria-describedby={error ? 'vault-error' : undefined}
          invalid={!!error}
          oninput={() => (error = '')}
          bind:input={field}
          bind:shown={show}
          bind:value={password}
        />
        {#if error}<p class="error" id="vault-error" role="alert">{error}</p>{/if}
        {#if creating}
          <div class="meter meter--{strength.level}" aria-hidden="true"><span></span></div>
          <p class="hint">{t(`vault.strength.${strength.level}`)} · {t('vault.minLength')}</p>
        {/if}
      </div>

      {#if creating}
        <div class="field">
          <label for="vault-confirm">{t('vault.repeatPassword')}</label>
          <PasswordInput
            id="vault-confirm"
            autocomplete="new-password"
            data-testid="vault-confirm"
            invalid={!!confirm && confirm !== password}
            bind:shown={show}
            bind:value={confirm}
          />
          {#if confirm && confirm !== password}<p class="error">{t('lock.mismatch')}</p>{/if}
        </div>

        <label class="check">
          <input type="checkbox" data-testid="vault-ack" bind:checked={acknowledged} />
          <span>{t('vault.noRecovery')}</span>
        </label>
      {/if}

      <button
        class="btn btn--primary submit"
        type="submit"
        disabled={busy || (creating ? !canCreate : !password)}
      >
        {#if busy}{t('lock.unlocking')}{:else}<Icon
            name={creating ? 'shield-check' : 'lock-open'}
            size={16}
          />{t(creating ? 'vault.create' : 'vault.unlock')}{/if}
      </button>
    </form>
  </div>
</div>

<style>
  .gate {
    --field-h: 42px;
    display: grid;
    place-items: center;
    min-height: 100%;
    padding: var(--space-5) var(--space-4);
  }

  .card {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: min(100%, 25rem);
    padding: var(--space-6) var(--space-5) var(--space-5);
    text-align: center;
  }

  .badge {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    margin-bottom: var(--space-4);
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
  }

  h1 {
    font-size: var(--text-xl);
  }

  .lead {
    margin: var(--space-2) 0 var(--space-5);
    color: var(--text-dim);
    font-size: var(--text-md);
    line-height: 1.5;
  }

  .form {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    width: 100%;
    text-align: start;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .field label {
    font-size: var(--text-md);
    font-weight: 500;
  }

  .meter {
    height: 6px;
    border-radius: var(--radius-full);
    background: var(--surface-3);
    overflow: hidden;
  }

  .meter span {
    display: block;
    height: 100%;
    width: 15%;
    background: var(--danger);
    transition:
      width var(--dur-3) var(--ease-out),
      background var(--dur-2);
  }

  .meter--fair span {
    width: 45%;
    background: var(--warn);
  }

  .meter--good span {
    width: 72%;
    background: var(--ok);
  }

  .meter--strong span {
    width: 100%;
    background: var(--ok);
  }

  .hint {
    color: var(--text-faint);
    font-size: var(--text-sm);
  }

  .check {
    display: flex;
    gap: var(--space-2);
    align-items: flex-start;
    color: var(--text-dim);
    font-size: var(--text-md);
    cursor: pointer;
  }

  .error {
    color: var(--danger);
    font-size: var(--text-md);
  }

  .submit {
    width: 100%;
    height: var(--field-h);
    font-weight: 600;
  }
</style>
