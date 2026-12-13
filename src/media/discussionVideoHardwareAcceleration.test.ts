// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareDiscussionVideoPair } from './discussionVideoPreparation';
import { MediaPipelineTrace } from './mediaPipelineDiagnostic';
import { setVideoHardwareAccelerationPreference } from './videoHardwareAccelerationPreference';

const { init, track, dispose } = vi.hoisted(() => ({
  init: vi.fn(),
  dispose: vi.fn(),
  track: {
    getCodec: async () => 'avc',
    getDisplayWidth: vi.fn(async () => 3840),
    getDisplayHeight: vi.fn(async () => 2160),
    computeFrameRateMetrics: async () => ({ bestGuessFrameRate: 30 }),
    canDecode: async () => true,
  },
}));

vi.mock('mediabunny', () => ({
  Conversion: { init },
  Input: class {
    getPrimaryVideoTrack = async () => track;
    computeDuration = async () => 5;
    getFirstTimestamp = async () => 0;
    getPrimaryAudioTrack = async () => null;
    getMimeType = async () => 'video/mp4';
    dispose = dispose;
  },
  BlobSource: class {},
  Mp4OutputFormat: class {},
  WebMOutputFormat: class {},
  BufferTarget: class {},
  Output: class {},
  MP4: {}, QTFF: {}, WEBM: {},
}));

beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
  track.getDisplayWidth.mockResolvedValue(3840);
  track.getDisplayHeight.mockResolvedValue(2160);
});

afterEach(() => {
  localStorage.clear();
  init.mockReset();
  dispose.mockClear();
  vi.restoreAllMocks();
});

const source = () => new File([new Uint8Array(100)], 'private.mp4', { type: 'video/mp4' });

it.each(['no-preference', 'prefer-hardware'] as const)(
  'snapshots %s for MP4 and WebM, reporting only timings of stages reached',
  async mode => {
    setVideoHardwareAccelerationPreference(mode);
    init.mockImplementationOnce(async () => {
      setVideoHardwareAccelerationPreference(mode === 'no-preference' ? 'prefer-hardware' : 'no-preference');
      throw new Error('MP4 init failed');
    }).mockResolvedValueOnce({
      isValid: true, utilizedTracks: [track], state: 'failed',
      execute: async () => { throw new Error('WebM execute failed'); },
    });
    const trace = new MediaPipelineTrace();
    await expect(prepareDiscussionVideoPair(
      source(), 'test-actor', new AbortController().signal, vi.fn(), undefined, trace,
    )).rejects.toThrow('MEDIA_VIDEO_PREPARATION_FAILED');

    expect(init).toHaveBeenCalledTimes(2);
    expect(init).toHaveBeenNthCalledWith(1, expect.objectContaining({
      video: expect.objectContaining({ codec: 'avc', hardwareAcceleration: mode }),
    }));
    expect(init).toHaveBeenNthCalledWith(2, expect.objectContaining({
      video: expect.objectContaining({ codec: 'vp8', hardwareAcceleration: mode }),
    }));
    const fields = trace.snapshot();
    expect(fields).toMatchObject({
      hardwareAccelerationMode: mode,
      compressionRequired: 'true',
      mp4Attempt: 'VIDEO_CONVERSION_INVALID',
      webmAttempt: 'VIDEO_CONVERSION_FAILED',
      mp4ConversionInitMs: expect.stringMatching(/^\d/),
      webmConversionInitMs: expect.stringMatching(/^\d/),
      webmConversionMs: expect.stringMatching(/^\d/),
    });
    expect(fields.mp4ConversionMs).toBeUndefined();
    expect(JSON.stringify(fields)).not.toContain('private.mp4');
  },
);

it('skips conversion when compression is unnecessary, even with hardware preferred', async () => {
  setVideoHardwareAccelerationPreference('prefer-hardware');
  track.getDisplayWidth.mockResolvedValue(1280);
  track.getDisplayHeight.mockResolvedValue(720);
  const controller = new AbortController();
  const trace = new MediaPipelineTrace();
  // Stop before preview so this test does not require a media element with real decoding.
  await expect(prepareDiscussionVideoPair(
    source(), 'test-actor', controller.signal, () => controller.abort(), undefined, trace,
  )).rejects.toMatchObject({ name: 'AbortError' });
  expect(init).not.toHaveBeenCalled();
  expect(trace.snapshot()).toMatchObject({
    compressionRequired: 'false', mp4Attempt: 'not-needed', webmAttempt: 'not-needed',
  });
  expect(trace.snapshot().conversionInitMs).toBeUndefined();
});

it('preserves the native Android MP4 if measured timing differs slightly from the capture profile', async () => {
  track.getDisplayWidth.mockResolvedValue(1280);
  track.getDisplayHeight.mockResolvedValue(720);
  vi.spyOn(track, 'computeFrameRateMetrics').mockResolvedValue({ bestGuessFrameRate: 30.1 });
  const controller = new AbortController();
  const trace = new MediaPipelineTrace();

  await expect(prepareDiscussionVideoPair(
    source(), 'test-actor', controller.signal, () => controller.abort(), undefined, trace, true,
  )).rejects.toMatchObject({ name: 'AbortError' });

  expect(init).not.toHaveBeenCalled();
  expect(trace.snapshot()).toMatchObject({ compressionRequired: 'false', mp4Attempt: 'not-needed' });
});

it('cancels the active conversion without attempting a fallback', async () => {
  const controller = new AbortController();
  const cancel = vi.fn(async () => {});
  const conversion = {
    isValid: true, utilizedTracks: [track], state: 'executing', cancel,
    execute: async () => {
      conversion.state = 'cancelled';
      controller.abort();
      throw controller.signal.reason;
    },
  };
  init.mockResolvedValueOnce(conversion);
  await expect(prepareDiscussionVideoPair(
    source(), 'test-actor', controller.signal, vi.fn(),
  )).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancel).toHaveBeenCalledOnce();
  expect(init).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalled();
});
