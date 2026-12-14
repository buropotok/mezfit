import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { VideoTrimRange } from '../media/videoTrim';

export type AndroidVideoPreparationStatus =
  | { state: 'idle' }
  | { state: 'preparing'; progress?: number }
  | { state: 'error'; code: string };

const androidMedia = registerPlugin<{
  addListener(event: 'videoPreparation', listener: (status: AndroidVideoPreparationStatus) => void): Promise<PluginListenerHandle>;
  cancelPreparation(): Promise<void>;
  createVideoFile(input: { size: number; mime: string }): Promise<{ id: string }>;
  createPhotoFile(input: { size: number; mime: string }): Promise<{ id: string }>;
  createVideoSource(input: { size: number; mime: string }): Promise<{ id: string }>;
  appendVideoFile(input: { id: string; offset: number; data: string }): Promise<void>;
  putVideo(input: { id: string; url: string }): Promise<{ status: number; body: string }>;
  saveVideo(input: { id: string; name: string }): Promise<{ saved: boolean; location?: 'gallery' }>;
  prepareVideo(input: { id: string; startMs: number; endMs?: number }): Promise<{ uri: string }>;
  releaseVideoFile(input: { id: string }): Promise<void>;
}>('MezfitMedia');

const chunkBytes = 192 * 1024;

function readChunk(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === 'string') resolve(result.slice(result.indexOf(',') + 1));
      else reject(new Error('Cannot read video chunk'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Cannot read video chunk'));
    reader.readAsDataURL(blob);
  });
}

async function withStagedMedia<T>(file: File, signal: AbortSignal | undefined, run: (id: string) => Promise<T>,
  kind: 'video' | 'photo' | 'video-source' = 'video'): Promise<T> {
  signal?.throwIfAborted();
  const input = { size: file.size, mime: file.type.split(';', 1)[0].toLowerCase().trim() };
  const { id } = await (kind === 'photo' ? androidMedia.createPhotoFile(input)
    : kind === 'video-source' ? androidMedia.createVideoSource(input) : androidMedia.createVideoFile(input));
  const release = () => androidMedia.releaseVideoFile({ id }).catch(() => undefined);
  const onAbort = () => { void release(); };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    for (let offset = 0; offset < file.size; offset += chunkBytes) {
      signal?.throwIfAborted();
      const data = await readChunk(file.slice(offset, offset + chunkBytes));
      signal?.throwIfAborted();
      await androidMedia.appendVideoFile({ id, offset, data });
    }
    signal?.throwIfAborted();
    const result = await run(id);
    signal?.throwIfAborted();
    return result;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await release();
  }
}

export function watchAndroidVideoPreparation(listener: (status: AndroidVideoPreparationStatus) => void) {
  return androidMedia.addListener('videoPreparation', listener);
}

export function cancelAndroidVideoPreparation() {
  return androidMedia.cancelPreparation();
}

export function saveAndroidDiscussionVideo(file: File, signal: AbortSignal) {
  return withStagedMedia(file, signal, id => androidMedia.saveVideo({ id, name: file.name }));
}

export function saveAndroidDiscussionPhoto(file: File, signal: AbortSignal) {
  return withStagedMedia(file, signal, id => androidMedia.saveVideo({ id, name: file.name }), 'photo');
}

export function prepareAndroidDiscussionVideo(file: File, range: VideoTrimRange | undefined, signal: AbortSignal) {
  return withStagedMedia(file, signal, async id => {
    const cancel = () => { void cancelAndroidVideoPreparation().catch(() => undefined); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const { uri } = await androidMedia.prepareVideo({ id, startMs: Math.round((range?.start ?? 0) * 1000),
        ...(range ? { endMs: Math.round(range.end * 1000) } : {}) });
      signal.throwIfAborted();
      const response = await fetch(Capacitor.convertFileSrc(uri), { signal });
      if (!response.ok) throw new Error('Cannot read prepared video');
      const blob = await response.blob();
      if (!blob.size) throw new Error('Empty prepared video');
      return new File([blob], 'Видео.mp4', { type: 'video/mp4' });
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }, 'video-source');
}

export async function uploadAndroidDiscussionVideo(file: File, url: string, signal: AbortSignal): Promise<Response> {
  const { status, body } = await withStagedMedia(file, signal, id => androidMedia.putVideo({ id, url }));
  return new Response(body || null, { status });
}
