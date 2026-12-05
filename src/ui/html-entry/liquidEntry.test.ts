// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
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

it('captures the visible logo once, warps the capture, and hands off to the native panel', async () => {
  document.body.innerHTML = `
    <main data-pulsing style="background-color: black">
      <div class="liquid-entry__frame">
        <img class="liquid-entry__origin" style="opacity: .8" />
        <div class="liquid-entry__surface" hidden></div>
        <section class="liquid-entry__panel" hidden><button>Войти</button></section>
      </div>
    </main>`;
  const entry = document.querySelector('main')!;
  const frame = entry.querySelector('.liquid-entry__frame')!;
  const logo = entry.querySelector('img')!;
  const panel = entry.querySelector('section')!;
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 40, 360, 440));
  vi.spyOn(logo, 'getBoundingClientRect').mockReturnValue(new DOMRect(107, 167, 186, 186));
  vi.spyOn(logo, 'naturalWidth', 'get').mockReturnValue(512);
  Object.defineProperty(logo, 'decode', { value: async () => {} });

  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('Path2D', class {
    constructor(readonly value: string) {}
  });
  const callbacks: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callbacks.push(callback));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(window.performance, 'now').mockReturnValue(0);

  const drawImage = vi.fn(() => expect(logo.hidden).toBe(false));
  const capture = { fillRect: vi.fn(), drawImage, globalAlpha: 1 };
  const output = {};
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementationOnce(() => capture as unknown as CanvasRenderingContext2D)
    .mockImplementationOnce(() => output as CanvasRenderingContext2D);

  const opened = openLiquidEntry(entry);
  await vi.waitFor(() => expect(paintLiquidMesh).toHaveBeenCalledOnce());

  expect(capture.globalAlpha).toBe(.8);
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(logo, 0, 0, 186, 186);
  expect(logo.hidden).toBe(true);
  const first = vi.mocked(paintLiquidMesh).mock.calls[0];
  expect(first[0]).toBe(output);
  expect(first[1].width).toBe(186);
  expect(first[7]).toBeInstanceOf(Path2D);
  expect(panel.hidden).toBe(true);

  callbacks.shift()!(300);
  const next = vi.mocked(paintLiquidMesh).mock.calls[1];
  expect(next[1]).toBe(first[1]);
  expect(next[2]).not.toEqual(first[2]);
  expect(next[5]).toBeGreaterThan(0);
  expect(drawImage).toHaveBeenCalledOnce();

  callbacks.shift()!(650);
  await opened;
  expect(panel.hidden).toBe(false);
  expect(panel.inert).toBe(false);
  expect(entry.querySelector('canvas')).toBeNull();
});
