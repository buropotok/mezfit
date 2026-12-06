import { paintLiquidPopoverTextNode } from '../liquidPopoverText';

/** Paint the positioned HTML entry form into a local texture, as Liquid Popover
 * does for its positioned menu rows. Field values stay in the native controls.
 */
export function paintLiquidEntryTexture(context: CanvasRenderingContext2D, panel: HTMLElement) {
  const bounds = panel.getBoundingClientRect();
  const win = panel.ownerDocument.defaultView!;
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);

  function paint(element: HTMLElement) {
    const style = win.getComputedStyle(element);
    if (element.hidden || style.display === 'none' || style.visibility === 'hidden') return;
    const rect = element.getBoundingClientRect();
    const x = rect.left - bounds.left;
    const y = rect.top - bounds.top;
    if (element instanceof HTMLImageElement) {
      if (element.complete && element.naturalWidth && rect.width && rect.height) {
        context.drawImage(element, x, y, rect.width, rect.height);
      }
      return;
    }
    if (element.matches('button, a, input') && rect.width && rect.height) {
      context.beginPath();
      const radius = Math.min(Number.parseFloat(style.borderTopLeftRadius) || 0, rect.height / 2);
      if (typeof context.roundRect === 'function') context.roundRect(x, y, rect.width, rect.height, radius);
      else context.rect(x, y, rect.width, rect.height);
      if (style.backgroundColor) {
        context.fillStyle = style.backgroundColor;
        context.fill();
      }
      const border = Number.parseFloat(style.borderTopWidth);
      if (border > 0) {
        context.lineWidth = border;
        context.strokeStyle = style.borderTopColor;
        context.stroke();
      }
    }
    for (const child of element.childNodes) {
      if (child instanceof HTMLElement) paint(child);
      else if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
        paintLiquidPopoverTextNode(context, element, child, bounds);
      }
    }
  }

  for (const element of panel.children) {
    if (element instanceof HTMLElement) paint(element);
  }
}
