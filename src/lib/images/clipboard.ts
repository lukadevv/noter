import { getAsset } from '$lib/db/repo/assets'
import { ui } from '$lib/stores/ui.svelte'
import { t } from '$lib/i18n/index.svelte'

/** Copies a stored image to the clipboard, and says how it went. */
export async function copyImage(id: string): Promise<void> {
  try {
    const asset = await getAsset(id)
    if (!asset) {
      ui.toast(t('gallery.missing'), 'warn')
      return
    }
    // Browsers only accept PNG on the clipboard; anything else is redrawn as one.
    const png = asset.blob.type === 'image/png' ? asset.blob : await toPng(asset.blob)
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    ui.toast(t('toast.imageCopied'), 'ok')
  } catch {
    ui.toast(t('toast.copyDenied'), 'warn')
  }
}

async function toPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  bitmap.close()
  return new Promise((resolve, reject) => {
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('No PNG'))), 'image/png')
  })
}
