// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DiscussionMediaDraft } from '../data/cloud/discussion-media';
import { prepareDiscussionVideoPair } from './discussionVideoPreparation';
import { prepareVideoExport } from './prepareVideoExport';

vi.mock('./prepareVideoExport', () => ({ prepareVideoExport: vi.fn() }));
vi.mock('mediabunny', () => ({
  Input: class {
    getPrimaryVideoTrack = async () => ({
      getCodec: async () => 'avc',
      getDisplayWidth: async () => 480,
      getDisplayHeight: async () => 640,
      getRotation: async () => 0,
      getFlip: async () => false,
      computeFrameRateMetrics: async () => ({ bestGuessFrameRate: 30 }),
    });
    computeDuration = async () => 5;
    getFirstTimestamp = async () => 0;
    getPrimaryAudioTrack = async () => null;
    getMimeType = async () => 'video/mp4';
    dispose() {}
  },
  BlobSource: class {},
  CanvasSink: vi.fn(),
  MP4: {}, QTFF: {}, WEBM: {},
}));

const source = new File(['fragmented recording'], 'recording.mp4', { type: 'video/mp4' });
const playable = new File(['rebuilt recording'], source.name, { type: 'video/mp4' });
const note: DiscussionMediaDraft = {
  id: 'note', storageKey: 'note', mediaType: 'video-note', mimeType: source.type,
  sizeBytes: source.size, durationSeconds: 5, fileName: source.name, uploadState: 'uploading',
};
const thumbnail = new Blob(['preview'], { type: 'image/webp' });
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
const remux = vi.mocked(prepareVideoExport);

function mediaLoads(playableUrl: string) {
  return vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLMediaElement, url) {
    this.dispatchEvent(new Event(url === playableUrl ? 'loadeddata' : 'error'));
  });
}

beforeEach(() => {
  createObjectURL.mockReset().mockReturnValueOnce('blob:original').mockReturnValueOnce('blob:rebuilt');
  revokeObjectURL.mockClear();
  remux.mockReset().mockResolvedValue(playable);
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createObjectURL;
    static revokeObjectURL = revokeObjectURL;
  });
  vi.stubGlobal('crypto', {
    getRandomValues: crypto.getRandomValues.bind(crypto),
    subtle: { digest: async () => new ArrayBuffer(32) },
  });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(2);
  vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(5);
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(480);
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(640);
  vi.spyOn(HTMLMediaElement.prototype, 'currentTime', 'set').mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('seeked'));
  });
  const context = {
    drawImage: vi.fn(),
    getImageData: vi.fn(() => ({ data: new Uint8ClampedArray([255, 255, 255, 255]) })),
    putImageData: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(thumbnail));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  { note: undefined, expected: playable },
  { note, expected: source },
])('uses a rebuilt MP4 to recover the preview and preserves the video-note Full contract', async ({ note, expected }) => {
  mediaLoads('blob:rebuilt');
  const result = await prepareDiscussionVideoPair(source, 'test-actor', new AbortController().signal, vi.fn(), note);
  expect(result.file).toBe(expected);
  expect(result.thumbnail).toBe(thumbnail);
  expect(result.metadata).toMatchObject({ sizeBytes: expected.size, durationSeconds: 5 });
  expect(remux).toHaveBeenCalledOnce();
  expect(createObjectURL.mock.calls).toEqual([[source], [playable]]);
  expect(revokeObjectURL.mock.calls).toEqual([['blob:original'], ['blob:rebuilt']]);
});

it('keeps the original when the native player can open its first frame', async () => {
  mediaLoads('blob:original');
  const result = await prepareDiscussionVideoPair(source, 'test-actor', new AbortController().signal, vi.fn());
  expect(result.file).toBe(source);
  expect(remux).not.toHaveBeenCalled();
});

it('requests a muted inline frame when the browser preloads only metadata', async () => {
  let readyState: number = HTMLMediaElement.HAVE_METADATA;
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockImplementation(() => readyState);
  vi.spyOn(HTMLMediaElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event('loadedmetadata'));
  });
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLVideoElement) {
    expect(this.muted).toBe(true);
    expect(this.playsInline).toBe(true);
    readyState = HTMLMediaElement.HAVE_CURRENT_DATA;
    this.dispatchEvent(new Event('canplay'));
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

  const result = await prepareDiscussionVideoPair(source, 'test-actor', new AbortController().signal, vi.fn());
  expect(result.file).toBe(source);
  expect(result.thumbnail).toBe(thumbnail);
  expect(play).toHaveBeenCalledOnce();
  expect(pause).toHaveBeenCalledOnce();
  expect(remux).not.toHaveBeenCalled();
});

it('stops without reopening the video if the user cancels during recovery', async () => {
  mediaLoads('blob:rebuilt');
  const controller = new AbortController();
  remux.mockImplementationOnce(async () => {
    controller.abort();
    return playable;
  });
  await expect(prepareDiscussionVideoPair(source, 'test-actor', controller.signal, vi.fn()))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(createObjectURL).toHaveBeenCalledOnce();
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:original');
});
