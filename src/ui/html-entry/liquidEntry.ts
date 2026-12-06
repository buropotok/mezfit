import { LIQUID_CONVEX_GLASS, LIQUID_CONVEX_LIGHTING, resolveGlassRadius } from '../glassMaterial';
import { clamp, contourBounds, paintLiquidMesh } from '../liquidPopoverCanvas';
import { createLiquidMotion } from '../liquidPopoverGeometry';
import { paintLiquidEntryTexture } from './liquidEntryTexture';

const material = LIQUID_CONVEX_GLASS;
const lighting = LIQUID_CONVEX_LIGHTING;

/** Bind the UI kit's Liquid Convex preset to an HTML surface over a black canvas. */
function applyLiquidConvex(surface: HTMLElement, width: number, height: number) {
  const scale = Math.max(.34, Math.min(1.26, height / 150));
  const edge = lighting.edgeWidth * scale;
  const angle = lighting.rectangleLightAngle * Math.PI / 180;
  const offset = edge * .28 * lighting.directionality;
  const lightX = Math.cos(angle) * offset;
  const lightY = Math.sin(angle) * offset;
  const specularAlpha = material.bezel * (.12 + .36 * lighting.directionality);
  const properties = {
    'tint-r': material.tintR,
    'tint-g': material.tintG,
    'tint-b': material.tintB,
    'tint-a': material.tintA,
    blur: `${material.blur}px`,
    saturation: material.saturation,
    brightness: material.brightness,
    border: material.border,
    shadow: material.shadow,
    radius: `${resolveGlassRadius(width, height)}px`,
    'edge-outset': `${lighting.edgeOutset * scale}px`,
    'edge-light-blur': `${edge * .92}px`,
    'edge-dark-blur': `${edge * 2.25}px`,
    'edge-light-x': `${lightX}px`,
    'edge-light-y': `${lightY}px`,
    'edge-dark-x': `${-lightX * .78}px`,
    'edge-dark-y': `${-lightY * .78}px`,
    'edge-light-base-alpha': lighting.edgeLight * (.12 + (1 - lighting.directionality) * .28),
    'edge-light-dir-alpha': lighting.edgeLight * (.16 + .54 * lighting.directionality),
    'edge-dark-alpha': lighting.edgeDark * (.42 + .68 * lighting.directionality),
    'specular-angle': `${lighting.rectangleBezelAngle}deg`,
    'specular-width': `${lighting.bezelWidth}px`,
    'specular-softness': `${lighting.bezelSoftness}px`,
    'specular-primary-alpha': specularAlpha * lighting.primaryStrength,
    'specular-primary-side-alpha': specularAlpha * lighting.primaryStrength * .28,
    'specular-opposite-alpha': specularAlpha * lighting.oppositeStrength,
    'specular-opposite-side-alpha': specularAlpha * lighting.oppositeStrength * .28,
  };
  for (const [name, value] of Object.entries(properties)) {
    surface.style.setProperty(`--ui-glass-surface-${name}`, String(value));
  }
}

/** Reveal native HTML from the centered source of the shared Liquid Popover motion. */
export function openLiquidEntry(entry: HTMLElement): Promise<void> {
  const frame = entry.querySelector<HTMLElement>('.liquid-entry__frame')!;
  const origin = entry.querySelector<HTMLImageElement>('.liquid-entry__origin')!;
  const status = entry.querySelector<HTMLElement>('.liquid-entry__status');
  const panel = entry.querySelector<HTMLElement>('.liquid-entry__panel')!;
  const surface = entry.querySelector<HTMLElement>('.liquid-entry__surface')!;
  const doc = entry.ownerDocument;
  const win = doc.defaultView!;
  const reducedMotion = win.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const bounds = frame.getBoundingClientRect();
  const { width, height } = bounds;
  const originBounds = origin.getBoundingClientRect();

  applyLiquidConvex(surface, width, height);
  frame.style.setProperty('--entry-radius', `${resolveGlassRadius(width, height)}px`);
  surface.classList.add('ui-glass-surface', 'ui-glass-surface--directional',
    'ui-glass-surface--liquid-convex', 'ui-glass-surface--halo-lifted');

  function reveal() {
    delete entry.dataset.pulsing;
    if (status) status.hidden = true;
    origin.hidden = true;
    origin.style.removeProperty('opacity');
    surface.hidden = false;
    panel.hidden = false;
  }

  if (reducedMotion || !width || !height || !originBounds.width || !originBounds.height
    || typeof Path2D === 'undefined') {
    reveal();
    return Promise.resolve();
  }

  const texture = doc.createElement('canvas');
  texture.width = Math.ceil(width);
  texture.height = Math.ceil(height);
  const snapshotContext = texture.getContext('2d');
  const canvas = doc.createElement('canvas');
  const animationContext = canvas.getContext('2d');
  if (!snapshotContext || !animationContext) {
    reveal();
    return Promise.resolve();
  }

  const snapshot = snapshotContext;
  // Lay out the actual destination while keeping it invisible and inert.
  panel.inert = true;
  panel.style.opacity = '0';
  panel.hidden = false;
  paintLiquidEntryTexture(snapshot, panel);
  let textureDirty = false;
  const textureObserver = new MutationObserver(() => { textureDirty = true; });
  textureObserver.observe(panel, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'],
  });
  const panelImages = Array.from(panel.querySelectorAll('img'));
  function refreshTexture() { textureDirty = true; }
  for (const image of panelImages) image.addEventListener('load', refreshTexture);

  const x = width / 2;
  const y = height / 2;
  // Allow the shared geometry's overshoot and the halo to extend past the form.
  const bleed = 32;
  canvas.width = Math.ceil(width) + 2 * bleed;
  canvas.height = Math.ceil(height) + 2 * bleed;
  Object.assign(canvas.style, { left: `-${bleed}px`, top: `-${bleed}px` });
  canvas.className = 'liquid-entry__raster';
  canvas.setAttribute('aria-hidden', 'true');
  const destination = { x: x + bleed, y: y + bleed, w: width, h: height };
  const motion = createLiquidMotion({
    x: originBounds.left - bounds.left + originBounds.width / 2 + bleed,
    y: originBounds.top - bounds.top + originBounds.height / 2 + bleed,
    w: originBounds.width,
    h: originBounds.height,
  }, destination);
  const materialLayer = doc.createElement('div');
  materialLayer.className = 'liquid-entry__material-motion';
  frame.insertBefore(materialLayer, frame.firstChild);
  frame.insertBefore(canvas, materialLayer.nextSibling);
  materialLayer.appendChild(surface);
  surface.hidden = false;

  const context = animationContext;
  return new Promise(resolve => {
    let start: number | undefined;
    let animationFrame = 0;

    function finish() {
      win.cancelAnimationFrame(animationFrame);
      textureObserver.disconnect();
      for (const image of panelImages) image.removeEventListener('load', refreshTexture);
      win.removeEventListener('resize', finish);
      win.visualViewport?.removeEventListener('resize', finish);
      frame.insertBefore(surface, materialLayer);
      materialLayer.remove();
      for (const name of ['left', 'top', 'width', 'height', 'border-radius', 'clip-path',
        '--ui-glass-surface-radius']) {
        surface.style.removeProperty(name);
      }
      surface.style.setProperty('--ui-glass-surface-radius', `${resolveGlassRadius(width, height)}px`);
      canvas.remove();
      panel.inert = false;
      panel.style.removeProperty('opacity');
      panel.style.removeProperty('transform');
      panel.style.removeProperty('filter');
      reveal();
      resolve();
    }

    function draw(now: number) {
      start ??= now;
      const progress = clamp((now - start) / (motion.totalSeconds * 1000));
      if (progress === 1) {
        finish();
        return;
      }
      const loops = motion.contour(progress);
      const timeline = motion.timeline(progress);
      if (textureDirty) {
        textureDirty = false;
        panel.style.removeProperty('transform');
        paintLiquidEntryTexture(snapshot, panel);
      }
      paintLiquidMesh(context, texture, loops, timeline.shape,
        destination, 0, timeline.lens, false, new Path2D(motion.path(loops)));
      const { left, right, top, bottom } = contourBounds(loops);
      const glassWidth = right - left;
      const glassHeight = bottom - top;
      const shortSide = Math.min(glassWidth, glassHeight);
      const finalRadius = resolveGlassRadius(glassWidth, glassHeight);
      const radius = finalRadius + (shortSide / 2 - finalRadius) * (1 - timeline.shape);
      const localPath = motion.path(loops.map(loop =>
        loop.map(point => ({ x: point.x - left, y: point.y - top }))));
      Object.assign(surface.style, {
        left: `${left - bleed}px`, top: `${top - bleed}px`,
        width: `${glassWidth}px`, height: `${glassHeight}px`,
        borderRadius: `${radius}px`, clipPath: `path('${localPath}')`,
      });
      surface.style.setProperty('--ui-glass-surface-radius', `${radius}px`);
      origin.style.opacity = String(1 - timeline.opacity);
      canvas.style.opacity = String(timeline.opacity * (1 - timeline.handoff));
      canvas.style.filter = `blur(${timeline.blur}px)`;

      if (timeline.handoff > 0) {
        panel.style.opacity = String(timeline.opacity * timeline.handoff);
        panel.style.filter = `blur(${timeline.blur}px)`;
        panel.style.transform = `translate(${(left + right) / 2 - destination.x}px, ${(top + bottom) / 2 - destination.y}px) scale(${(right - left) / width}, ${(bottom - top) / height})`;
      }
      animationFrame = win.requestAnimationFrame(draw);
    }

    draw(win.performance.now());
    delete entry.dataset.pulsing;
    if (status) status.hidden = true;
    win.addEventListener('resize', finish);
    win.visualViewport?.addEventListener('resize', finish);
  });
}
