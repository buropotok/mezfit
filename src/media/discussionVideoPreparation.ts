import { APP_ERROR_CODES, withErrorCode } from '../../shared/app-error-codes';
import { DISCUSSION_MEDIA_KEY_PATTERN, DISCUSSION_PHOTO_PREVIEW_MAX_BYTES,
  discussionMediaSenderPrefix } from '../../shared/discussion-media-limits';
import type { DiscussionMediaDraft } from '../data/cloud/discussion-media';
import { createDirectMediaKey, validateDirectMedia } from './directMediaUpload';
import { MediaPipelineTrace, metric } from './mediaPipelineDiagnostic';
import { prepareVideoExport } from './prepareVideoExport';
import { getVideoHardwareAccelerationPreference } from './videoHardwareAccelerationPreference';
import type { MediaPipelineDiagnosticCode } from '../../shared/video-recording-diagnostic';

const MiB = 1024 * 1024;
const preparationError = (message: string) => new Error(withErrorCode(message, APP_ERROR_CODES.MEDIA_VIDEO_PREPARATION_FAILED));

export function discussionVideoDimensions(width: number, height: number) {
  const limitWidth = width > height ? 1280 : 720;
  const limitHeight = height > width ? 1280 : 720;
  const scale = Math.min(1, limitWidth / width, limitHeight / height);
  return { width: Math.max(2, Math.floor(width * scale / 2) * 2),
    height: Math.max(2, Math.floor(height * scale / 2) * 2) };
}

export function discussionVideoNeedsCompression(width: number, height: number, fps: number, size: number, duration: number) {
  const limitWidth = width > height ? 1280 : 720;
  const limitHeight = height > width ? 1280 : 720;
  return width > limitWidth || height > limitHeight || fps > 30.05 || size > 24 * MiB
    || (size > 6 * MiB && size * 8 / duration > 2_000_000);
}

const decodedFrame = (video: HTMLVideoElement, signal: AbortSignal, time?: number) => new Promise<void>((resolve, reject) => {
  const firstFrame = time === undefined;
  const event = firstFrame ? 'loadeddata' : 'seeked';
  let settled = false;
  let requestedPlayback = false;
  const clear = () => {
    settled = true;
    clearTimeout(timer);
    video.removeEventListener(event, ready);
    if (firstFrame) {
      video.removeEventListener('loadedmetadata', requestFirstFrame);
      video.removeEventListener('canplay', ready);
    }
    video.removeEventListener('error', fail);
    signal.removeEventListener('abort', fail);
    if (requestedPlayback) video.pause();
  };
  const ready = () => {
    if (settled || (firstFrame && video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA)) return;
    clear();
    resolve();
  };
  const fail = () => {
    if (settled) return;
    clear();
    reject(preparationError('Устройство не смогло открыть кадр видео. Выберите другой файл.'));
  };
  const requestFirstFrame = () => {
    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) { ready(); return; }
    // WebKit can load metadata without preloading a frame. The preview element is muted and inline.
    requestedPlayback = true;
    void video.play().then(ready, () => { /* Keep waiting for a frame from native preload. */ });
  };
  const timer = setTimeout(fail, firstFrame ? 12_000 : 3_000);
  video.addEventListener(event, ready);
  if (firstFrame) {
    video.addEventListener('loadedmetadata', requestFirstFrame, { once: true });
    video.addEventListener('canplay', ready);
  }
  video.addEventListener('error', fail);
  signal.addEventListener('abort', fail, { once: true });
  if (signal.aborted) fail();
  else if (time !== undefined) {
    try { video.currentTime = time; } catch { fail(); }
  }
});

async function captureOrientedVideoFrame(canvas: HTMLCanvasElement, file: Blob, duration: number, note: boolean, signal: AbortSignal) {
  const { CanvasSink, Input, BlobSource, MP4, QTFF, WEBM } = await import('mediabunny');
  signal.throwIfAborted();
  const input = new Input({ source: new BlobSource(file), formats: [MP4, QTFF, WEBM] });
  const dispose = () => input.dispose();
  signal.addEventListener('abort', dispose, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || (!await track.getRotation() && !await track.getFlip()) || !await track.canDecode()) return false;
    const [width, height, start] = await Promise.all([
      track.getDisplayWidth(), track.getDisplayHeight(), track.getFirstTimestamp(),
    ]);
    const scale = Math.min(1, 480 / Math.max(width, height));
    const sink = new CanvasSink(track, {
      width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), fit: 'contain', poolSize: 1,
    });
    const offset = note ? Math.min(0.04, duration / 2) : Math.min(3, duration / 2);
    const frame = await sink.getCanvas(start + offset) ?? await sink.getCanvas(start);
    if (!frame || frame.canvas.width < 1 || frame.canvas.height < 1) return false;
    signal.throwIfAborted();
    const context = canvas.getContext('2d');
    if (!context) return false;
    canvas.width = frame.canvas.width;
    canvas.height = frame.canvas.height;
    context.drawImage(frame.canvas, 0, 0);
    return true;
  } catch {
    signal.throwIfAborted();
    // Some WebViews decode a file in the native element but not through WebCodecs.
    return false;
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}

function encodeVideoPreview(canvas: HTMLCanvasElement, type: string, quality: number, signal: AbortSignal): Promise<Blob | null> {
  return new Promise((resolve, reject) => {
    const finish = (blob: Blob | null) => {
      signal.removeEventListener('abort', cancel);
      resolve(blob);
    };
    const cancel = () => {
      signal.removeEventListener('abort', cancel);
      reject(signal.reason);
    };
    if (signal.aborted) cancel();
    else {
      signal.addEventListener('abort', cancel, { once: true });
      try { canvas.toBlob(finish, type, quality); }
      catch (reason) {
        signal.removeEventListener('abort', cancel);
        reject(reason);
      }
    }
  });
}

async function createDiscussionVideoPreview(source: File, duration: number, note: boolean, signal: AbortSignal, trace: MediaPipelineTrace) {
  trace.start('preview', 'previewMs');
  trace.fail('VIDEO_PREVIEW_FRAME_FAILED');
  signal.throwIfAborted();
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  let file = source;
  let url = URL.createObjectURL(file);
  const loadFrame = () => {
    const ready = decodedFrame(video, signal);
    video.src = url;
    return ready;
  };
  const releaseSource = () => {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };
  try {
    video.preload = 'auto';
    video.playsInline = true;
    video.muted = true;
    try {
      await loadFrame();
    } catch (reason) {
      signal.throwIfAborted();
      // Some browser recordings have a fragmented MP4 header that the native player cannot open.
      const playable = await prepareVideoExport(file, signal).catch(() => {
        signal.throwIfAborted();
        throw reason;
      });
      signal.throwIfAborted();
      if (playable === file) throw reason;
      const playableUrl = URL.createObjectURL(playable);
      releaseSource();
      file = playable;
      url = playableUrl;
      await loadFrame();
    }

    const maxDuration = note ? 60 : 180;
    const measured = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration;
    if (measured <= 0 || measured > maxDuration + (note ? 0.2 : 0)) {
      trace.expectedFailure = measured > maxDuration + (note ? 0.2 : 0);
      throw preparationError(note ? 'Видеокружок должен быть не длиннее 1 минуты.' : 'Видео должно быть не длиннее 3 минут.');
    }
    if (!video.videoWidth || !video.videoHeight) throw preparationError('В видео нет доступных кадров.');
    const playbackDuration = Math.min(maxDuration, measured);
    Object.assign(trace.fields, { outputWidth: metric(video.videoWidth), outputHeight: metric(video.videoHeight),
      outputDurationMs: metric(playbackDuration * 1000), ...(note ? { sourceWidth: metric(video.videoWidth),
        sourceHeight: metric(video.videoHeight), sourceDurationMs: metric(playbackDuration * 1000) } : {}) });
    if (!await captureOrientedVideoFrame(canvas, file, playbackDuration, note, signal)) {
      const scale = Math.min(1, 480 / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context || video.readyState < 2) throw preparationError('В видео нет доступных кадров.');
      canvas.width = width;
      canvas.height = height;
      const draw = () => context.drawImage(video, 0, 0, width, height);
      const hasLight = () => context.getImageData(0, 0, width, height).data
        .some((value, index) => index % 4 !== 3 && value > 16);
      draw();
      const first = hasLight() ? context.getImageData(0, 0, width, height) : undefined;
      const target = note ? Math.min(0.04, playbackDuration / 2)
        : playbackDuration > 3.04 ? 3 : playbackDuration / 2;
      for (const time of new Set([target, playbackDuration / 2])) {
        if (time <= 0 || Math.abs(video.currentTime - time) < 0.001) continue;
        try { await decodedFrame(video, signal, time); }
        catch { signal.throwIfAborted(); continue; }
        if (video.readyState < 2) continue;
        draw();
        if (hasLight()) break;
        if (first) context.putImageData(first, 0, 0);
      }
    }
    const { width, height } = canvas;
    trace.fail('VIDEO_PREVIEW_ENCODE_FAILED');
    let bounded: Blob | undefined;
    let format = 'image/webp';
    for (const [size, quality] of [[480, 0.82], [480, 0.68], [400, 0.66], [320, 0.55], [240, 0.45]]) {
      signal.throwIfAborted();
      const thumb = document.createElement('canvas');
      try {
        const ratio = Math.min(1, size / Math.max(width, height));
        thumb.width = Math.max(1, Math.round(width * ratio));
        thumb.height = Math.max(1, Math.round(height * ratio));
        const ctx = thumb.getContext('2d');
        if (!ctx) break;
        ctx.drawImage(canvas, 0, 0, thumb.width, thumb.height);
        const encode = (type: string) => encodeVideoPreview(thumb, type, quality, signal);
        let blob = await encode(format);
        if (format === 'image/webp' && blob?.type !== format) {
          format = 'image/jpeg';
          blob = await encode(format);
        }
        signal.throwIfAborted();
        if (!blob || blob.type !== format || !blob.size || blob.size > DISCUSSION_PHOTO_PREVIEW_MAX_BYTES) continue;
        if (blob.size <= 50 * 1024) return { file, thumbnail: blob, duration: playbackDuration };
        if (!bounded || blob.size < bounded.size) bounded = blob;
      } finally {
        thumb.width = thumb.height = 0;
      }
    }
    if (bounded) return { file, thumbnail: bounded, duration: playbackDuration };
    throw preparationError('Не удалось создать обложку видео. Выберите другой файл.');
  } catch (reason) {
    if (!signal.aborted && trace.fields.failureReason === 'VIDEO_PREVIEW_FRAME_FAILED') {
      trace.fields.mediaErrorCode = String(video.error?.code ?? 0);
      trace.fields.mediaReadyState = String(video.readyState);
      trace.fields.mediaNetworkState = String(video.networkState);
    }
    throw reason;
  } finally {
    releaseSource();
    canvas.width = canvas.height = 0;
  }
}

async function prepareVideoFile(file: File, signal: AbortSignal, onProgress: (value: number) => void, trace: MediaPipelineTrace,
  androidCapture: boolean) {
  const hardwareAcceleration = getVideoHardwareAccelerationPreference();
  trace.fields.hardwareAccelerationMode = hardwareAcceleration;
  trace.start('analysis', 'analysisMs');
  trace.fail('VIDEO_SOURCE_READ_FAILED');
  if (!file.size || file.size > 1024 * MiB) {
    trace.expectedFailure = true;
    throw preparationError('Выберите видео размером до 1 ГБ.');
  }
  const media = await import('mediabunny');
  signal.throwIfAborted();
  const open = (source: Blob) => new media.Input({ source: new media.BlobSource(source),
    formats: [media.MP4, media.QTFF, media.WEBM] });
  const input = open(file);
  const dispose = () => input.dispose();
  signal.addEventListener('abort', dispose, { once: true });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw preparationError('В файле нет видеодорожки.');
    const [end, start, width, height, rate, audio, mime] = await Promise.all([
      input.computeDuration(), input.getFirstTimestamp(), video.getDisplayWidth(), video.getDisplayHeight(),
      video.computeFrameRateMetrics(), input.getPrimaryAudioTrack(), input.getMimeType(),
    ]);
    const duration = end - start;
    Object.assign(trace.fields, {
      sourceMimeType: mime.split(';', 1)[0], sourceWidth: metric(width), sourceHeight: metric(height),
      sourceFps: metric(rate.bestGuessFrameRate), sourceDurationMs: metric(duration * 1000),
      sourceVideoCodec: await video.getCodec().catch(() => undefined) ?? 'unknown',
      sourceAudioCodec: audio ? await audio.getCodec().catch(() => undefined) ?? 'unknown' : 'none',
    });
    signal.throwIfAborted();
    if (!Number.isFinite(duration) || duration <= 0 || duration > 180) {
      trace.expectedFailure = duration > 180;
      throw preparationError('Видео должно быть не длиннее 3 минут.');
    }
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 35_000_000) {
      trace.fail('VIDEO_SOURCE_DIMENSIONS_INVALID');
      throw preparationError('Не удалось определить размер кадра видео.');
    }
    const type = mime.split(';', 1)[0];
    // The local Android camera returns an already encoded MP4 that has passed native validation.
    const nativeMp4 = androidCapture && type === 'video/mp4';
    const needsCompression = !nativeMp4 && discussionVideoNeedsCompression(width, height, rate.bestGuessFrameRate, file.size, duration);
    trace.fields.compressionRequired = String(needsCompression);
    if (!needsCompression) {
      const full = type === file.type ? file : new File([file], file.name, { type });
      validateDirectMedia(full);
      Object.assign(trace.fields, { outputWidth: metric(width), outputHeight: metric(height),
        outputVideoCodec: trace.fields.sourceVideoCodec, outputAudioCodec: trace.fields.sourceAudioCodec,
        outputFps: metric(rate.bestGuessFrameRate), mp4Attempt: 'not-needed', webmAttempt: 'not-needed' });
      trace.finish();
      return { file: full, duration };
    }
    trace.fields.mp4Attempt = 'not-attempted';
    trace.fields.webmAttempt = 'not-attempted';
    trace.start('capability', 'capabilityMs');
    trace.fail('VIDEO_SOURCE_DECODER_UNAVAILABLE');
    if (!await video.canDecode()) {
      trace.fail('VIDEO_SOURCE_DECODER_UNAVAILABLE');
      throw preparationError('Кодек видео недоступен на этом устройстве. Выберите другой файл.');
    }
    const { width: outputWidth, height: outputHeight } = discussionVideoDimensions(width, height);
    const audioBitrate = audio ? 80_000 : 0;
    const bitrateBudget = Math.min(18 * MiB, file.size * 0.8) * 8 / duration;
    const videoBitrate = Math.round(Math.max(150_000, Math.min(2_000_000, bitrateBudget - audioBitrate)));
    Object.assign(trace.fields, { targetVideoBitrate: metric(videoBitrate), targetAudioBitrate: metric(audioBitrate) });
    const player = document.createElement('video');
    const profiles = [
      { format: new media.Mp4OutputFormat({ fastStart: 'in-memory' }), video: 'avc', audio: 'aac', extension: 'mp4', type: 'video/mp4',
        playback: 'video/mp4; codecs="avc1.42E01F, mp4a.40.2"' },
      { format: new media.WebMOutputFormat(), video: 'vp8', audio: 'opus', extension: 'webm', type: 'video/webm',
        playback: 'video/webm; codecs="vp8, opus"' },
    ] as const;
    for (const profile of profiles) {
      signal.throwIfAborted();
      const attempt = `${profile.extension}Attempt` as const;
      const rejected = (code: MediaPipelineDiagnosticCode) => {
        trace.fields[attempt] = code;
        trace.fail(code);
      };
      trace.start('capability', 'capabilityMs');
      if (!player.canPlayType(audio ? profile.playback : profile.type)) {
        rejected('VIDEO_PROFILE_PLAYBACK_UNSUPPORTED');
        continue;
      }
      const target = new media.BufferTarget();
      const output = new media.Output({ format: profile.format, target });
      try {
        trace.start('conversion-init', 'conversionInitMs', `${profile.extension}ConversionInitMs`);
        const conversion = await media.Conversion.init({ input, output, tracks: 'primary', showWarnings: false,
          video: { width: outputWidth, height: outputHeight, fit: 'contain',
            frameRate: Math.max(1, Math.min(30, Math.round(rate.bestGuessFrameRate) || 30)),
            allowTransformationMetadata: false, forceTranscode: true, codec: profile.video, bitrate: videoBitrate,
            hardwareAcceleration },
          audio: { codec: profile.audio, bitrate: 80_000 } });
        trace.finish();
        const cancel = () => { void conversion.cancel().catch(() => undefined); };
        signal.addEventListener('abort', cancel, { once: true });
        try {
          signal.throwIfAborted();
          if (!conversion.isValid || !conversion.utilizedTracks.includes(video)
            || (audio && !conversion.utilizedTracks.includes(audio))) {
            const unavailable = conversion.discardedTracks.find(item => item.reason === 'no_encodable_target_codec');
            rejected(unavailable?.track === video ? 'VIDEO_ENCODER_UNAVAILABLE'
              : unavailable && unavailable.track === audio ? 'AUDIO_ENCODER_UNAVAILABLE' : 'VIDEO_CONVERSION_INVALID');
            continue;
          }
          trace.start('conversion', 'conversionMs', `${profile.extension}ConversionMs`);
          conversion.onProgress = onProgress;
          await conversion.execute();
        } finally {
          trace.finish();
          signal.removeEventListener('abort', cancel);
          if (conversion.state === 'idle' || conversion.state === 'executing') await conversion.cancel();
        }
        signal.throwIfAborted();
        trace.start('output-check', 'outputCheckMs');
        if (!target.buffer?.byteLength) { rejected('VIDEO_OUTPUT_EMPTY'); continue; }
        trace.fields.outputSizeBytes = metric(target.buffer.byteLength);
        trace.fields.outputMimeType = profile.type;
        if (target.buffer.byteLength >= file.size * 0.9) { rejected('VIDEO_COMPRESSION_INSUFFICIENT'); continue; }
        const name = file.name.replace(/\.[^.]+$/, '');
        const full = new File([target.buffer], `${name}.${profile.extension}`, { type: profile.type });
        validateDirectMedia(full);
        const verification = open(full);
        const disposeVerification = () => verification.dispose();
        signal.addEventListener('abort', disposeVerification, { once: true });
        try {
          const result = await verification.getPrimaryVideoTrack();
          if (!result || (await verification.getMimeType()).split(';', 1)[0] !== profile.type
            || Boolean(await verification.getPrimaryAudioTrack()) !== Boolean(audio)) {
            rejected('VIDEO_OUTPUT_TRACKS_INVALID');
            continue;
          }
          const [w, h, resultDuration, rotation, flip, fps] = await Promise.all([
            result.getDisplayWidth(), result.getDisplayHeight(), verification.computeDuration(),
            result.getRotation(), result.getFlip(), result.computeFrameRateMetrics(),
          ]);
          Object.assign(trace.fields, { outputWidth: metric(w), outputHeight: metric(h),
            outputFps: metric(fps.bestGuessFrameRate), outputDurationMs: metric(resultDuration * 1000) });
          if (w !== outputWidth || h !== outputHeight) { rejected('VIDEO_OUTPUT_DIMENSIONS_INVALID'); continue; }
          if (rotation || flip) { rejected('VIDEO_OUTPUT_ORIENTATION_INVALID'); continue; }
          if (fps.bestGuessFrameRate > 30.05) { rejected('VIDEO_OUTPUT_FPS_INVALID'); continue; }
          if (!Number.isFinite(resultDuration) || resultDuration <= 0 || resultDuration > 180
            || Math.abs(resultDuration - duration) > 0.25) { rejected('VIDEO_OUTPUT_DURATION_INVALID'); continue; }
          trace.fields[attempt] = 'ok';
          trace.fields.outputVideoCodec = profile.video;
          trace.fields.outputAudioCodec = audio ? profile.audio : 'none';
          trace.finish();
          return { file: full, duration: resultDuration };
        } finally {
          signal.removeEventListener('abort', disposeVerification);
          disposeVerification();
        }
      } catch {
        trace.finish();
        signal.throwIfAborted();
        rejected(trace.fields.pipelineStage === 'conversion-init' ? 'VIDEO_CONVERSION_INVALID' : 'VIDEO_CONVERSION_FAILED');
        // A second container/codec is the only fallback. The original requires compression.
      }
    }
    throw preparationError('Не удалось сжать видео на этом устройстве. Выберите меньший файл или другой формат.');
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}

export async function prepareDiscussionVideoPair(
  source: File, accountId: string, parentSignal: AbortSignal, onProgress: (value: number | null) => void,
  note?: DiscussionMediaDraft, trace = new MediaPipelineTrace(), androidCapture = false,
): Promise<{ file: File; metadata: DiscussionMediaDraft; thumbnail: Blob }> {
  const preparationStarted = performance.now();
  Object.assign(trace.fields, { mediaKind: note ? 'video-note' : 'video',
    sourceMimeType: source.type.split(';', 1)[0], sourceSizeBytes: metric(source.size),
    ...(note ? { compressionRequired: 'false' } : {}) });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 180_000);
  parentSignal.addEventListener('abort', cancel, { once: true });
  try {
    parentSignal.throwIfAborted();
    const { file, duration } = note
      ? { file: source, duration: note.durationSeconds ?? 0 }
      : await prepareVideoFile(source, controller.signal, onProgress, trace, androidCapture);
    Object.assign(trace.fields, { outputMimeType: file.type.split(';', 1)[0],
      outputSizeBytes: metric(file.size), outputDurationMs: metric(duration * 1000) });
    onProgress(null);
    const preview = await createDiscussionVideoPreview(file, duration, Boolean(note), controller.signal, trace);
    trace.finish();
    trace.fail('VIDEO_ATTACHMENT_KEY_FAILED');
    trace.fields.pipelineStage = 'metadata';
    const { thumbnail } = preview;
    const full = note ? file : preview.file;
    const id = DISCUSSION_MEDIA_KEY_PATTERN.exec(createDirectMediaKey())?.[3];
    if (!id) throw preparationError('Не удалось создать ключ вложения.');
    const prefix = `mvp-media/${await discussionMediaSenderPrefix(accountId)}`;
    controller.signal.throwIfAborted();
    const mimeType = validateDirectMedia(full);
    trace.fields.outputSizeBytes = metric(full.size);
    delete trace.fields.failureReason;
    return { file: full, thumbnail, metadata: {
      id, storageKey: `${prefix}/full/${id}`, mediaType: note ? 'video-note' : 'video',
      mimeType, sizeBytes: full.size, durationSeconds: preview.duration, fileName: full.name,
      uploadState: 'uploading',
      preview: { storageKey: `${prefix}/preview/${id}`, mimeType: thumbnail.type, sizeBytes: thumbnail.size },
    } };
  } catch (error) {
    parentSignal.throwIfAborted();
    if (controller.signal.aborted) {
      trace.fail('VIDEO_PREPARATION_TIMEOUT');
      throw preparationError('Подготовка видео заняла слишком много времени. Выберите другой файл.');
    }
    if (error instanceof Error && error.message.endsWith(`(Код: ${APP_ERROR_CODES.MEDIA_VIDEO_PREPARATION_FAILED})`)) throw error;
    throw preparationError('Не удалось подготовить видео. Проверьте формат файла и свободное место и попробуйте снова.');
  } finally {
    trace.finish();
    trace.fields.preparationMs = metric(performance.now() - preparationStarted);
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', cancel);
  }
}
