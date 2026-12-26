<script lang="ts">
  import Group from './Group.svelte'
  import Switch from '../ui/Switch.svelte'
  import { desktop } from '$lib/platform/desktop.svelte'
  import { theme } from '$lib/stores/theme.svelte'
  import { ui } from '$lib/stores/ui.svelte'
  import { t } from '$lib/i18n/index.svelte'

  /** What the switch shows: overridden while changing, and put back if the system says no. */
  let on = $derived(desktop.autostart === 'on')

  async function change(enable: boolean) {
    await desktop.setAutostart(enable).catch(() => ui.toast(t('settings.desktop.autostartFailed'), 'warn'))
    on = desktop.autostart === 'on'
  }

  // Read again on coming back: it can be changed in the system's own settings.
  $effect(() => {
    const read = () => void desktop.readAutostart().catch(() => {})
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  })
</script>

<Group title={t('settings.desktop.title')}>
  <Switch
    label={t('settings.desktop.autostart')}
    hint={t(
      desktop.autostart === 'blocked'
        ? 'settings.desktop.autostartBlocked'
        : 'settings.desktop.autostartHint',
    )}
    testid="autostart"
    disabled={desktop.autostart === null || desktop.autostart === 'blocked'}
    bind:checked={on}
    onchange={(enable) => void change(enable)}
  />
  {#if desktop.tray}
    <Switch
      label={t('settings.desktop.closeToTray')}
      hint={t('settings.desktop.closeToTrayHint')}
      testid="close-to-tray"
      checked={theme.settings.desktop.closeToTray}
      onchange={(closeToTray) => theme.update({ desktop: { ...theme.settings.desktop, closeToTray } })}
    />
  {/if}
</Group>
