// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { resolveGlassRadius } from '../glassMaterial';
import { paintLiquidMesh } from '../liquidPopoverCanvas';
import { openLiquidEntry } from './liquidEntry';

vi.mock('../liquidPopoverCanvas', async importOriginal => ({
  ...await importOriginal<typeof import('../liquidPopoverCanvas')>(),
  paintLiquidMesh: vi.fn(),
}));

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('warps the positioned destination form and hands off to the same native panel', async () => {
  document.body.innerHTML = `
    <main data-pulsing style="background-color: black">
      <div class="liquid-entry__frame">
        <img class="liquid-entry__origin" />
        <div class="liquid-entry__surface" hidden></div>
        <section class="liquid-entry__panel" hidden>
          <h1>Вход</h1><label>Логин<input value="private"></label>
          <button>Войти</button><p hidden>Ошибка</p>
        </section>
      </div>
    </main>`;
  const entry = document.querySelector('main')!;
  const frame = entry.querySelector('.liquid-entry__frame')!;
  const logo = entry.querySelector('img')!;
  const panel = entry.querySelector('section')!;
  const surface = entry.querySelector<HTMLElement>('.liquid-entry__surface')!;
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 360, 440));
  vi.spyOn(logo, 'getBoundingClientRect').mockReturnValue(new DOMRect(107, 167, 186, 186));
  vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 360, 440));
  vi.spyOn(panel.querySelector('input')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(40, 150, 320, 44));
  vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(new Range(), {
    getBoundingClientRect: () => new DOMRect(60, 100, 8, 16),
  }));

  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('Path2D', class {
    constructor(readonly value: string) {}
  });
  const callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callbacks.push(callback));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(window.performance, 'now').mockReturnValue(0);

  const capture = {
    canvas: { width: 360, height: 440 },
    clearRect: vi.fn(), beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), stroke: vi.fn(),
    drawImage: vi.fn(), fillText: vi.fn<(glyph: string, x: number, y: number) => void>(),
    measureText: () => ({ actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3 }),
  };
  const output = {};
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementationOnce(() => capture as unknown as CanvasRenderingContext2D)
    .mockImplementationOnce(() => output as CanvasRenderingContext2D);

  const opened = openLiquidEntry(entry);
  await vi.waitFor(() => expect(paintLiquidMesh).toHaveBeenCalledOnce());

  expect(capture.drawImage).not.toHaveBeenCalled();
  expect(capture.roundRect).toHaveBeenCalledExactlyOnceWith(20, 110, 320, 44, 0);
  expect(capture.fillText.mock.calls.map(([glyph]) => glyph).join('')).toBe('ВходЛогинВойти');
  expect(logo.hidden).toBe(true);
  expect(logo.style.opacity).toBe('');
  const first = vi.mocked(paintLiquidMesh).mock.calls[0];
  expect(first[0]).toBe(output);
  expect(first[1].width).toBe(360);
  expect(first[1].height).toBe(440);
  expect(first[8]).toBeInstanceOf(Path2D);
  expect(panel.style.opacity).toBe('0');
  expect(panel.inert).toBe(true);
  expect(surface.hidden).toBe(false);
  expect(surface.classList.contains('ui-glass-surface--liquid-convex')).toBe(true);
  const initialClip = surface.style.clipPath;
  expect(initialClip).toMatch(/^path\(/);
  expect(surface.style.borderRadius).toBe(`${resolveGlassRadius(
    Number.parseFloat(surface.style.width),
    Number.parseFloat(surface.style.height),
  )}px`);
  expect(entry.querySelector('svg')).toBeNull();

  callbacks.shift()!(300);
  const next = vi.mocked(paintLiquidMesh).mock.calls[1];
  expect(next[1]).toBe(first[1]);
  expect(next[2]).not.toEqual(first[2]);
  expect(next[6]).toBeGreaterThan(0);
  expect(logo.style.opacity).toBe('');
  expect(capture.clearRect).toHaveBeenCalledOnce();
  expect(surface.style.clipPath).not.toBe(initialClip);

  callbacks.shift()!(650);
  await opened;
  expect(logo.hidden).toBe(true);
  expect(panel.hidden).toBe(false);
  expect(panel.inert).toBe(false);
  expect(panel.style.opacity).toBe('');
  expect(entry.querySelector('canvas')).toBeNull();
  expect(frame.querySelector('.liquid-entry__surface')).toBe(surface);
  expect(surface.hidden).toBe(false);
  expect(surface.style.clipPath).toBe('');
});
