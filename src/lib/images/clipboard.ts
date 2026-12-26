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
  const canvas = document.createElement('canvas')
  const draw = (source: CanvasImageSource, width: number, height: number) => {
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')!.drawImage(source, 0, 0, width, height)
  }
  if (blob.type === 'image/svg+xml') {
    const url = URL.createObjectURL(blob)
    try {
      const { image, width, height } = await loadSvg(url)
      draw(image, width, height)
    } finally {
      URL.revokeObjectURL(url)
    }
  } else {
    const bitmap = await createImageBitmap(blob)
    draw(bitmap, bitmap.width, bitmap.height)
    bitmap.close()
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('No PNG'))), 'image/png')
  })
}

/** Longest edge of a drawing that does not say how big it is. */
const SVG_EDGE = 1024

/**
 * Loads a vector image, which `createImageBitmap` cannot read. One with no size
 * of its own gets one here: some browsers report it as 0 by 0 and draw nothing.
 */
async function loadSvg(url: string): Promise<{ image: HTMLImageElement; width: number; height: number }> {
  const image = new Image()
  image.src = url
  await image.decode()
  const width = image.naturalWidth || SVG_EDGE
  const height = image.naturalHeight || SVG_EDGE
  image.width = width
  image.height = height
  return { image, width, height }
}
