import { LIQUID_CONVEX_GLASS, LIQUID_CONVEX_LIGHTING, resolveGlassRadius } from '../glassMaterial';
import { createLiquidMotion } from '../liquidPopoverGeometry';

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
  const { width, height } = frame.getBoundingClientRect();
  const diameter = Math.min(width, height) / 2;
  applyLiquidConvex(surface, width, height);
  frame.style.setProperty('--entry-radius', `${resolveGlassRadius(width, height)}px`);
  surface.classList.add('ui-glass-surface', 'ui-glass-surface--directional',
    'ui-glass-surface--liquid-convex', 'ui-glass-surface--halo-lifted');
  delete entry.dataset.pulsing;
  if (status) status.hidden = true;

  function reveal() {
    origin.hidden = true;
    surface.hidden = false;
    panel.hidden = false;
  }

  if (!width || !height || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    reveal();
    return Promise.resolve();
  }

  const x = width / 2;
  const y = height / 2;
  const motion = createLiquidMotion({ x, y, w: diameter, h: diameter }, { x, y, w: width, h: height });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.classList.add('liquid-entry__morph');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('fill', 'rgb(18 18 20 / .16)');
  path.setAttribute('stroke', 'rgb(255 255 255 / .32)');
  path.setAttribute('stroke-width', '1');
  svg.appendChild(path);
  frame.insertBefore(svg, frame.firstChild);

  return new Promise(resolve => {
    let start: number | undefined;
    function draw(now: number) {
      start ??= now;
      const progress = Math.min(1, (now - start) / (motion.totalSeconds * 1000));
      if (progress === 1) {
        svg.remove();
        origin.style.removeProperty('opacity');
        reveal();
        resolve();
        return;
      }
      path.setAttribute('d', motion.path(motion.contour(progress)));
      svg.style.opacity = String(Math.min(1, progress * 8));
      origin.style.opacity = String(Math.max(0, 1 - progress * 3));
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  });
}
