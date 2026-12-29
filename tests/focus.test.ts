// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { trapFocus } from '$lib/ui/portal'

function setup() {
  document.body.innerHTML = '<button id="opener"></button><button id="other"></button>'
  const byId = (id: string) => document.getElementById(id)!
  byId('opener').focus()
  const dialog = document.createElement('div')
  dialog.innerHTML = '<button id="inside"></button>'
  document.body.append(dialog)
  const trap = trapFocus(dialog)
  byId('inside').focus()
  return { byId, dialog, trap }
}

describe('where focus goes when a dialog closes', () => {
  afterEach(() => (document.body.innerHTML = ''))

  it('goes back to what opened it', () => {
    const { byId, trap } = setup()
    trap.destroy()
    expect(document.activeElement).toBe(byId('opener'))
  })

  it('goes back too when the dialog left the page first', () => {
    const { byId, dialog, trap } = setup()
    dialog.remove()
    trap.destroy()
    expect(document.activeElement).toBe(byId('opener'))
  })

  it('stays where the person moved it while the dialog was closing', () => {
    const { byId, trap } = setup()
    byId('other').focus()
    trap.destroy()
    expect(document.activeElement).toBe(byId('other'))
  })
})
