import { useEffect, useRef, useState } from 'react';
import { APP_ERROR_CODES, withErrorCode } from '../../shared/app-error-codes';
import { DISCUSSION_MEDIA_KEY_PATTERN, discussionMediaSenderPrefix } from '../../shared/discussion-media-limits';
import { reportVideoRecordingFailure } from '../video-note/video-recording-diagnostics';
import { MediaUploadError, validateDirectMedia } from '../media/directMediaUpload';
import { discussionMediaUploadMatchesSession } from '../media/discussionMediaAvailability';
import { uploadMirroredDiscussionMedia, acceptMediaReplica, resumeMediaReplicaUploads } from '../media/dualMediaUpload';
import { discardUnpublishedDiscussionPhoto, readDiscussionMedia, storeDiscussionMedia, storeDiscussionPhoto } from '../media/discussionMediaCache';
import { prepareDiscussionVideoPair } from '../media/discussionVideoPreparation';
import { prepareVideoExport } from '../media/prepareVideoExport';
import { MediaPipelineTrace, metric, localMediaFailure, type MediaPipelineFields } from '../media/mediaPipelineDiagnostic';
import { createDiscussionPhotoPreview, prepareDiscussionPhoto } from '../media/discussionPhotoPreview';
import { prepareDiscussionMessage, type DiscussionMessageInput } from '../data/cloud/discussions';
import type { DiscussionMessageView } from '../data/cloud/discussion-views';
import type { DiscussionPort } from './discussion-session';
import { discussionMediaInputMime, inspectDiscussionMedia, prepareDiscussionVoice, prepareDiscussionVideoNote } from './discussion-media-file';
import type { VoiceRecording } from '../voice-note/useVoiceRecorder';
import type { VideoNoteRecording } from '../video-note/useVideoNoteRecorder';
import type { useDiscussionDraft } from './useDiscussionDraft';
import { isNativeAndroid } from '../platform/capacitor';

type Selection = Awaited<ReturnType<typeof inspectDiscussionMedia>> & {
  separate?: DiscussionMessageInput; restored?: boolean; photoPreview?: Blob; diagnostics?: MediaPipelineFields;
};
type Phase = 'idle' | 'checking' | 'uploading' | 'publishing' | 'clearing' | 'failed';
type OutgoingMedia = Pick<DiscussionMessageInput, 'id' | 'createdAt'> & { attachmentId: string };
interface PendingMedia {
  command: DiscussionMessageInput;
  selected?: Selection;
  preview?: string;
  error: string;
}

/** Assign ownership before a new browser draft is staged; never rewrite a
 * previously committed key or a prepared Full/Preview pair during recovery. */
async function bindBrowserSelection(selected: Selection, accountId: string): Promise<Selection> {
  const match = DISCUSSION_MEDIA_KEY_PATTERN.exec(selected.metadata.storageKey);
  const prefix = await discussionMediaSenderPrefix(accountId);
  if (!match || (match[1] && match[1] !== prefix)) throw new MediaUploadError('INVALID_KEY');
  return match[1] ? selected : { ...selected, metadata: { ...selected.metadata,
    storageKey: `mvp-media/${prefix}/${match[3]}` } };
}

async function storeSelectedMedia(accountId: string, selected: Selection, trace: MediaPipelineTrace) {
  const { storageKey, mimeType, sizeBytes, preview, mediaType } = selected.metadata;
  const entry = { accountId, storageKey, mimeType, sizeBytes };
  trace.start('local-save', 'localSaveMs');
  try {
    if (!preview) await storeDiscussionMedia(entry, selected.file, true);
    else {
      const thumbnail = selected.photoPreview ?? await readDiscussionMedia({ ...preview, accountId });
      if (!thumbnail) throw new Error('DISCUSSION_PHOTO_PREVIEW_MISSING');
      await storeDiscussionPhoto(entry, selected.file, preview, thumbnail, mediaType === 'video-note');
    }
  } catch (reason) {
    const failure = localMediaFailure(reason);
    if (!trace.fields.failureReason) trace.fail(failure.code);
    trace.fields.errorName = failure.errorName;
    throw reason;
  } finally { trace.finish(); }
}

function selectionTrace(selected: Selection) {
  return new MediaPipelineTrace({ ...selected.diagnostics, mediaKind: selected.metadata.mediaType,
    mediaMimeType: selected.metadata.mimeType, mediaSizeBytes: metric(selected.file.size),
    outputMimeType: selected.metadata.mimeType, outputSizeBytes: metric(selected.file.size),
    outputDurationMs: selected.metadata.durationSeconds == null ? undefined : metric(selected.metadata.durationSeconds * 1000),
  });
}

// Canonical identifiers are logged; legacy numeric display IDs are preserved
// for existing support messages and contract tests. See docs/operations/error-codes.md.
function sendFailureCode(reason: unknown, savingFile: boolean, aborted: boolean) {
  if (aborted || (reason instanceof MediaUploadError && reason.code === 'CANCELLED')) return APP_ERROR_CODES.MEDIA_SEND_CANCELLED;
  if (reason instanceof MediaUploadError) {
    if (reason.code === 'NETWORK') {
      return reason.stage === 'signer' ? APP_ERROR_CODES.MEDIA_SEND_NETWORK_SIGNER
        : reason.stage === 'put' ? APP_ERROR_CODES.MEDIA_SEND_NETWORK_PUT
        : reason.stage === 'head' ? APP_ERROR_CODES.MEDIA_SEND_NETWORK_HEAD
        : APP_ERROR_CODES.MEDIA_SEND_NETWORK_OTHER;
    }
    if (reason.code === 'TIMEOUT') return APP_ERROR_CODES.MEDIA_SEND_TIMEOUT;
    if (reason.code === 'SIGNER_AUTH') return APP_ERROR_CODES.MEDIA_SEND_AUTH;
    if (reason.code === 'SIGNER_UNAVAILABLE') return APP_ERROR_CODES.MEDIA_SEND_SIGNER_UNAVAILABLE;
    if (reason.code === 'HTTP') return APP_ERROR_CODES.MEDIA_SEND_STORAGE_HTTP;
    return APP_ERROR_CODES.MEDIA_SEND_STORAGE_UNKNOWN;
  }
  return savingFile ? APP_ERROR_CODES.MEDIA_SEND_LOCAL_SAVE : APP_ERROR_CODES.MEDIA_SEND_MESSAGE;
}

/** Stable mapping: an existing support screenshot with Код 1…12 stays actionable. */
const legacyMediaCodes: Record<ReturnType<typeof sendFailureCode>, number> = {
  MEDIA_SEND_NETWORK_SIGNER: 1, MEDIA_SEND_NETWORK_PUT: 2,
  MEDIA_SEND_NETWORK_HEAD: 3, MEDIA_SEND_NETWORK_OTHER: 4,
  MEDIA_SEND_TIMEOUT: 5, MEDIA_SEND_AUTH: 6,
  MEDIA_SEND_SIGNER_UNAVAILABLE: 7, MEDIA_SEND_STORAGE_HTTP: 8,
  MEDIA_SEND_STORAGE_UNKNOWN: 9, MEDIA_SEND_LOCAL_SAVE: 10,
  MEDIA_SEND_MESSAGE: 11, MEDIA_SEND_CANCELLED: 12,
};

function describeSendError(reason: unknown, savingFile: boolean, aborted: boolean, browserSession = false): string {
  const code = sendFailureCode(reason, savingFile, aborted);
  const visible = (message: string) => message + ' (Код ' + legacyMediaCodes[code] + ')';
  if (code === APP_ERROR_CODES.MEDIA_SEND_CANCELLED) return visible('Загрузка отменена. Можно повторить отправку');
  if (reason instanceof MediaUploadError) {
    if (reason.code === 'NETWORK' || reason.code === 'TIMEOUT') {
      return visible('Mezfit облако недоступно. Проверьте сеть и повторите отправку');
    }
    if (reason.code === 'SIGNER_AUTH') return visible(browserSession
      ? 'Mezfit облако не разрешило загрузку. Проверьте, действует ли вход в ваш аккаунт, и повторите отправку'
      : 'Mezfit облако не разрешило загрузку. Переоткройте Mezfit в Telegram');
    if (reason.code === 'SIGNER_UNAVAILABLE') return visible('Не удалось получить ссылку для загрузки. Повторите отправку');
    const detail = isNativeAndroid() && reason.code === 'HTTP' && reason.status
      ? ` HTTP ${reason.status}${reason.s3Code ? `, ${reason.s3Code}` : ''}.` : '';
    return visible(`Хранилище не приняло файл.${detail} Повторите отправку`);
  }
  return visible(savingFile
    ? 'Не удалось сохранить файл на устройстве. Освободите место и попробуйте ещё раз'
    : 'Не удалось сохранить сообщение. Повторите отправку');
}

export function useDiscussionMedia(repository: DiscussionPort, draft: ReturnType<typeof useDiscussionDraft>, enabled = true, browserSession = false) {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const [selection, setSelection] = useState<Selection>();
  const [videoProgress, setVideoProgress] = useState<number | null>();
  const [photos, setPhotos] = useState<Selection[]>([]);
  const [sendingPhotos, setSendingPhotos] = useState(false);
  const photoSend = useRef<AbortController | null>(null);
  const selectionRef = useRef<Selection | undefined>(selection);
  selectionRef.current = selection;
  const [selectedPreview, setPreview] = useState<{ selection: Selection; url: string }>();
  const preview = selectedPreview?.selection === selection ? selectedPreview?.url : undefined;
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string>();
  const [outgoing, setOutgoing] = useState<OutgoingMedia>();
  const [published, setPublished] = useState<DiscussionMessageView>();
  const [pendingMedia, setPendingMedia] = useState<PendingMedia[]>([]);
  const pendingRef = useRef<PendingMedia[]>([]);
  const updatePending = (next: PendingMedia[]) => { pendingRef.current = next; setPendingMedia(next); };
  const enqueuePending = (entry: PendingMedia) => {
    const existing = pendingRef.current.find(row => row.command.id === entry.command.id);
    if (existing?.preview) URL.revokeObjectURL(existing.preview);
    updatePending([...pendingRef.current.filter(row => row.command.id !== entry.command.id), entry]);
  };
  const active = useRef<AbortController | null>(null);
  const publishing = useRef(false);
  const interrupted = useRef(false);
  const storedKey = useRef<string | undefined>(undefined);
  const resume = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    photoSend.current?.abort(); photoSend.current = null;
    active.current?.abort(); active.current = null; resume.current = null;
    for (const entry of pendingRef.current) if (entry.preview) URL.revokeObjectURL(entry.preview);
  }, []);
  useEffect(() => {
    if (enabled) return;
    photoSend.current?.abort(); photoSend.current = null;
    setPhotos([]); setSendingPhotos(false); setVideoProgress(undefined);
    resume.current = null;
    const controller = active.current;
    active.current = null;
    controller?.abort();
    publishing.current = false;
    for (const entry of pendingRef.current) if (entry.preview) URL.revokeObjectURL(entry.preview);
    pendingRef.current = [];
    setPendingMedia([]);
    setSelection(undefined);
    setOutgoing(undefined);
    setPublished(undefined);
    setError(undefined);
    setPhase('idle');
  }, [enabled]);
  // Recover private, unsent media independently of the editable text composer.
  useEffect(() => {
    if (!enabled || !repository.listPendingMediaDrafts) return;
    let alive = true;
    void repository.listPendingMediaDrafts(draft.threadId).then(async commands => {
      for (const command of commands) {
        const metadata = command.draftMedia;
        if (!metadata) continue;
        const { storageKey, mimeType, sizeBytes, fileName } = metadata;
        const blob = await readDiscussionMedia({ accountId: repository.actorUserId, storageKey, mimeType, sizeBytes })
          .catch(() => undefined);
        if (!alive) return;
        const file = blob ? new File([blob], fileName, { type: mimeType }) : undefined;
        if (pendingRef.current.some(row => row.command.id === command.id)) continue;
        enqueuePending({ command, selected: file ? { file, metadata, separate: command, restored: true } : undefined,
          preview: file ? URL.createObjectURL(file) : undefined,
          error: file ? 'Файл сохранён на устройстве. Отправка не завершена.' : 'Локальный файл недоступен. Отмените отправку.' });
      }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [repository, repository.actorUserId, draft.threadId, enabled]);
  useEffect(() => {
    if (!selection) { setPreview(undefined); return; }
    const url = URL.createObjectURL(selection.file);
    setPreview({ selection, url });
    return () => URL.revokeObjectURL(url);
  }, [selection]);
  const savedCapture = draft.media;
  const savedMessage = draft.mediaMessage;
  useEffect(() => {
    if (!enabled || selection || !savedCapture) return;
    let current = true;
    const { storageKey, mimeType, sizeBytes, fileName } = savedCapture;
    void readDiscussionMedia({ accountId: repository.actorUserId, storageKey, mimeType, sizeBytes }).then(blob => {
      if (current && blob && !active.current) {
        storedKey.current = storageKey;
        setSelection({ file: new File([blob], fileName, { type: mimeType }), metadata: savedCapture, restored: true });
        if (savedMessage) {
          setOutgoing({ id: savedMessage.id, createdAt: savedMessage.createdAt, attachmentId: savedCapture.id });
          setPhase('failed');
        }
      }
    });
    return () => { current = false; };
  }, [repository.actorUserId, savedCapture, savedMessage, selection, enabled]);
  useEffect(() => {
    const retry = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false) {
        if (active.current) interrupted.current = true;
        return;
      }
      const operation = resume.current;
      resume.current = null;
      operation?.();
    };
    document.addEventListener('visibilitychange', retry);
    window.addEventListener('online', retry);
    window.addEventListener('offline', retry);
    return () => {
      document.removeEventListener('visibilitychange', retry);
      window.removeEventListener('online', retry);
      window.removeEventListener('offline', retry);
    };
  }, []);

  async function prepareVideo(file: File, controller: AbortController, note?: Selection['metadata'], androidCapture = false): Promise<Selection> {
    setVideoProgress(null);
    const trace = new MediaPipelineTrace();
    try {
      const pair = await prepareDiscussionVideoPair(file, repository.actorUserId, controller.signal, value => {
        if (active.current === controller && !controller.signal.aborted) setVideoProgress(value);
      }, note, trace, androidCapture);
      const diagnostics = trace.snapshot();
      return { file: pair.file, metadata: pair.metadata, photoPreview: pair.thumbnail, diagnostics };
    } catch (reason) {
      if (!controller.signal.aborted && !trace.expectedFailure) {
        reportVideoRecordingFailure(APP_ERROR_CODES.MEDIA_VIDEO_PREPARATION_FAILED, 'media', trace.snapshot(), repository.actorUserId);
      }
      throw reason;
    } finally {
      if (active.current === controller) setVideoProgress(undefined);
    }
  }

  async function choose(file: File, { sendToThread, onSelected, androidCapture = false }: {
    sendToThread?: string;
    onSelected?: () => boolean;
    androidCapture?: boolean;
  } = {}) {
    if (!enabledRef.current || active.current || photoSend.current || photos.length) return false;
    resume.current = null;
    const controller = new AbortController();
    active.current = controller;
    setError(undefined); setPhase('checking');
    try {
      const separate = sendToThread ? prepareDiscussionMessage(sendToThread, '') : undefined;
      const saved = separate ? undefined : draft.media;
      const newVideo = !saved && import.meta.env.VITE_DISCUSSION_VIDEO_VARIANTS_ENABLED === 'true'
        && discussionMediaInputMime(file)?.startsWith('video/');
      const next = newVideo
        ? await prepareVideo(file, controller, undefined, androidCapture)
        : await inspectDiscussionMedia(file, controller.signal);
      if (active.current !== controller) return false;
      if (controller.signal.aborted) { setPhase('idle'); return false; }
      if (saved && (saved.fileName !== next.metadata.fileName
        || saved.sizeBytes !== next.metadata.sizeBytes || saved.mimeType !== next.metadata.mimeType
        || saved.durationSeconds !== next.metadata.durationSeconds)) {
        throw new Error('Выберите тот же файл или удалите прежнее вложение');
      }
      const prepared = !saved && next.metadata.mediaType === 'photo'
        ? await prepareDiscussionPhoto(next.file, next.metadata, repository.actorUserId, controller.signal)
        : { metadata: saved ?? next.metadata };
      const photoPreview = saved?.preview
        ? await readDiscussionMedia({ ...saved.preview, accountId: repository.actorUserId })
          ?? (saved.mediaType === 'photo' ? await createDiscussionPhotoPreview(next.file, controller.signal) : undefined)
        : undefined;
      if (active.current !== controller) return false;
      if (controller.signal.aborted) { setPhase('idle'); return false; }
      const candidate: Selection = { ...next, ...(photoPreview ? { photoPreview } : {}), ...prepared, separate };
      let selected = candidate;
      if (browserSession && !saved) {
        try { selected = await bindBrowserSelection(candidate, repository.actorUserId); }
        catch (reason) {
          if (!controller.signal.aborted) {
            const trace = selectionTrace(candidate);
            trace.fields.pipelineStage = 'local-bind';
            trace.fail('MEDIA_LOCAL_BIND_FAILED');
            reportVideoRecordingFailure(APP_ERROR_CODES.MEDIA_SEND_LOCAL_SAVE, 'media', trace.snapshot(), repository.actorUserId);
          }
          throw reason;
        }
      }
      if (active.current !== controller || controller.signal.aborted) return false;
      if (onSelected?.() === false) { setPhase('idle'); return false; }
      setSelection(selected);
      if (selected.diagnostics) reportVideoRecordingFailure('MEDIA_PIPELINE_PREPARED', 'media', selected.diagnostics, repository.actorUserId);
      if (separate) {
        active.current = null;
        void send(selected);
      } else setPhase('idle');
      return true;
    } catch (reason) {
      if (active.current === controller) {
        if (controller.signal.aborted) setPhase('idle');
        else {
          setError(reason instanceof Error ? reason.message : withErrorCode('Не удалось проверить файл', APP_ERROR_CODES.MEDIA_INVALID_FORMAT));
          setPhase('failed');
        }
      }
      return false;
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  async function choosePhotos(files: File[]) {
    if (files.length === 1) return choose(files[0]);
    if (!files.length || !enabledRef.current || active.current || photoSend.current || selectionRef.current || draft.media) return;
    const controller = new AbortController();
    active.current = controller;
    setError(undefined); setPhase('checking');
    try {
      const checked: Selection[] = [];
      const rejected: string[] = [];
      for (const file of files) {
        try {
          const item = await inspectDiscussionMedia(file, controller.signal);
          if (item.metadata.mediaType !== 'photo') throw new Error('Ожидалось фото');
          const prepared = { ...item, ...await prepareDiscussionPhoto(item.file, item.metadata, repository.actorUserId, controller.signal) };
          checked.push(browserSession ? await bindBrowserSelection(prepared, repository.actorUserId) : prepared);
        } catch (reason) {
          const detail = reason instanceof Error ? reason.message : 'Не удалось проверить файл';
          rejected.push(file.name + ' — ' + detail);
        }
        if (controller.signal.aborted || active.current !== controller) return;
      }
      setPhotos(checked);
      setError(rejected.length ? rejected[0] + (rejected.length > 1 ? ` (Не добавлено фото: ${rejected.length})` : '') : undefined);
      setPhase(rejected.length ? 'failed' : 'idle');
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  function removePhoto(id?: string) {
    if (active.current || photoSend.current) return;
    setPhotos(current => id ? current.filter(item => item.metadata.id !== id) : []);
    setError(undefined); setPhase('idle');
  }

  async function sendPhotos() {
    if (!photos.length || !enabledRef.current || active.current || photoSend.current) return;
    const controller = new AbortController();
    photoSend.current = controller;
    resume.current = null;
    setSendingPhotos(true); setError(undefined); setPhase('uploading');
    const first = draft.mediaCommand();
    let trace: MediaPipelineTrace | undefined;
    try {
      for (const [index, photo] of photos.entries()) {
        if (controller.signal.aborted || !enabledRef.current) return;
        active.current = controller;
        trace = selectionTrace(photo);
        await storeSelectedMedia(repository.actorUserId, photo, trace);
        const input = index === 0 ? first : prepareDiscussionMessage(draft.threadId, '');
        // Finish this private draft even if the sheet closes during the local write.
        trace.start('draft', 'draftMs');
        const command = await draft.stageMedia({ ...photo.metadata, uploadState: 'uploading' }, input);
        trace.finish();
        if (active.current === controller) active.current = null;
        if (index === 0 && command) draft.detachMedia(first.id);
        if (photoSend.current !== controller || !enabledRef.current) return;
        setPhotos(current => current.filter(item => item.metadata.id !== photo.metadata.id));
        if (!command) continue;
        const selected = { ...photo, separate: command, diagnostics: trace.snapshot() };
        if (controller.signal.aborted) {
          enqueuePending({ command, selected, preview: URL.createObjectURL(selected.file),
            error: 'Фото сохранено на устройстве. Повторите отправку.' });
          return;
        }
        setSelection(selected);
        await send(selected, false, command);
      }
    } catch {
      if (photoSend.current !== controller || controller.signal.aborted) return;
      if (trace) reportVideoRecordingFailure(trace.fields.pipelineStage === 'draft'
        ? APP_ERROR_CODES.MEDIA_SEND_MESSAGE : APP_ERROR_CODES.MEDIA_SEND_LOCAL_SAVE,
      'media', trace.snapshot(), repository.actorUserId);
      setError('Не удалось сохранить фото на устройстве. Повторите отправку.');
      setPhase('failed');
    } finally {
      if (active.current === controller) active.current = null;
      if (photoSend.current === controller) {
        photoSend.current = null;
        setSendingPhotos(false);
        setPhase(current => current === 'uploading' ? 'idle' : current);
      }
    }
  }

  function chooseVoice(clip: VoiceRecording, immediately = false) {
    if (!enabledRef.current || active.current || photoSend.current || photos.length || selection || draft.media) return;
    setError(undefined);
    try {
      const next = prepareDiscussionVoice(clip);
      setSelection(next);
      if (immediately) void send(next);
      else setPhase('idle');
    } catch {
      setError(withErrorCode('Формат голосового не поддерживается или запись превышает 25 МБ', APP_ERROR_CODES.MEDIA_VOICE_UNSUPPORTED));
      reportVideoRecordingFailure(APP_ERROR_CODES.MEDIA_VOICE_UNSUPPORTED, 'voice');
      setPhase('failed');
    }
  }

  function sendVideoNote(clip: VideoNoteRecording, previewOnly = false) {
    if (!enabledRef.current || active.current || photoSend.current || photos.length || selection || draft.media) return;
    setError(undefined);
    try {
      const next = prepareDiscussionVideoNote(clip);
      setSelection(next);
      if (previewOnly) setPhase('idle');
      else void send(next);
    } catch {
      setError(withErrorCode('Не удалось подготовить видеокружок. Проверьте формат и размер записи.', APP_ERROR_CODES.MEDIA_VIDEO_NOTE_INVALID));
      reportVideoRecordingFailure(APP_ERROR_CODES.MEDIA_VIDEO_NOTE_INVALID, 'media');
      setPhase('failed');
    }
  }

  async function send(selected = selection, allowResume = true, staged?: DiscussionMessageInput) {
    if (!enabledRef.current || !selected || active.current) return;
    resume.current = null;
    const controller = new AbortController();
    active.current = controller;
    if (import.meta.env.VITE_DISCUSSION_VIDEO_NOTE_VARIANTS_ENABLED === 'true' && !staged
      && !selected.restored && selected.metadata.mediaType === 'video-note' && !selected.metadata.preview) {
      setPhase('checking'); setError(undefined);
      try {
        const pair = await prepareVideo(selected.file, controller, selected.metadata);
        if (active.current !== controller || controller.signal.aborted) return;
        selected = { ...selected, ...pair };
        setSelection(selected);
      } catch (reason) {
        if (active.current === controller && !controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'Не удалось подготовить видеокружок.');
          setPhase('failed');
        }
        return;
      } finally {
        if (active.current === controller && !selected.metadata.preview) {
          active.current = null;
          if (controller.signal.aborted) setPhase('idle');
        }
      }
    }
    interrupted.current = document.visibilityState === 'hidden' || navigator.onLine === false;
    let command: DiscussionMessageInput | null = staged ?? null;
    let savingFile = !staged;
    const trace = selectionTrace(selected);
    const sendStarted = performance.now();
    const message = selected.separate ?? draft.mediaCommand();
    setError(undefined);
    try {
      if (browserSession && !staged && !selected.restored && storedKey.current !== selected.metadata.storageKey
        && draft.media?.storageKey !== selected.metadata.storageKey) {
        trace.fields.pipelineStage = 'local-bind';
        selected = await bindBrowserSelection(selected, repository.actorUserId);
        if (active.current !== controller || controller.signal.aborted) throw new MediaUploadError('CANCELLED');
        setSelection(selected);
      }
      const { storageKey, mimeType, mediaType } = selected.metadata;
      // An existing draft or replica already commits this key to a specific size and payload.
      if (mediaType === 'video' && mimeType === 'video/mp4' && !staged && !selected.restored
        && storedKey.current !== storageKey && draft.media?.storageKey !== storageKey) {
        setPhase('checking');
        try {
          trace.start('remux', 'remuxMs');
          const file = await prepareVideoExport(selected.file, controller.signal);
          trace.finish();
          trace.fields.outputSizeBytes = metric(file.size);
          if (active.current !== controller || controller.signal.aborted) return;
          if (file !== selected.file) {
            const metadata = { ...selected.metadata, mimeType: validateDirectMedia(file), sizeBytes: file.size };
            selected = { ...selected, file, metadata };
            setSelection(selected);
          }
        } catch (reason) {
          if (active.current === controller && !controller.signal.aborted) {
            const code = APP_ERROR_CODES.MEDIA_VIDEO_PREPARATION_FAILED;
            trace.fail(reason instanceof Error && reason.message === 'VIDEO_EXPORT_COPY_UNAVAILABLE' ? 'VIDEO_EXPORT_COPY_UNAVAILABLE'
              : reason instanceof Error && reason.message === 'VIDEO_EXPORT_EMPTY' ? 'VIDEO_EXPORT_EMPTY' : 'VIDEO_EXPORT_FAILED');
            setError(withErrorCode('Не удалось подготовить длительность видео. Попробуйте ещё раз.', code));
            reportVideoRecordingFailure(code, 'media', trace.snapshot(), repository.actorUserId);
            setPhase('failed');
          }
          return;
        }
      }
      setOutgoing({ id: message.id, createdAt: message.createdAt, attachmentId: selected.metadata.id });
      setPhase('uploading');
      const { preview: photoPreview } = selected.metadata;
      if (!staged && (storedKey.current !== storageKey || selected.photoPreview)) {
        await storeSelectedMedia(repository.actorUserId, selected, trace);
        storedKey.current = storageKey;
      }
      savingFile = false;
      // Finish the private draft even if the sheet closes while IndexedDB is writing.
      if (!command) {
        trace.start('draft', 'draftMs');
        command = await draft.stageMedia({ ...selected.metadata, uploadState: 'uploading' }, selected.separate);
        trace.finish();
      }
      if (!enabledRef.current || controller.signal.aborted) throw new MediaUploadError('CANCELLED');
      if (!command) {
        if (active.current === controller) { setSelection(undefined); setOutgoing(undefined); setPhase('idle'); }
        return;
      }
      if (!discussionMediaUploadMatchesSession(selected.metadata.storageKey, selected.metadata.mimeType, browserSession)) {
        throw new MediaUploadError('SIGNER_AUTH');
      }
      trace.start('upload', 'uploadMs');
      const result = await uploadMirroredDiscussionMedia(selected.file, {
        accountId: repository.actorUserId, signal: controller.signal, retryKey: selected.metadata.storageKey,
        ...(browserSession ? { browserSession: true } : {}),
        ...(photoPreview ? { preview: photoPreview } : {}),
      });
      trace.finish();
      if (!enabledRef.current || controller.signal.aborted) throw new MediaUploadError('CANCELLED');
      publishing.current = true;
      setPhase('publishing');
      trace.start('publish', 'publishMs');
      const sent = await repository.send(command, result);
      trace.finish();
      trace.fields.sendMs = metric(performance.now() - sendStarted);
      reportVideoRecordingFailure('MEDIA_PIPELINE_COMPLETED', 'media', trace.snapshot(), repository.actorUserId);
      // Upload replication state is operational; a cache failure must not undo publication.
      await acceptMediaReplica(repository.actorUserId, result.key).catch(() => undefined);
      void resumeMediaReplicaUploads(repository.actorUserId, undefined, browserSession);
      draft.sent(command.id, selected.restored);
      if (active.current === controller) {
        if (sent.attachments?.length) setPublished(sent);
        setSelection(undefined); setOutgoing(undefined); setPhase('idle');
      }
    } catch (reason) {
      if (command) {
        try { await repository.updateDraftMedia?.(command.threadId, command.id, selected.metadata.storageKey, 'failed'); }
        catch { /* An uploading draft is also recoverable after reopening. */ }
      }
      if (active.current !== controller) return;
      const network = reason instanceof MediaUploadError && (reason.code === 'NETWORK' || reason.code === 'TIMEOUT');
      if (allowResume && network && interrupted.current && !controller.signal.aborted) {
        if (document.visibilityState !== 'hidden' && navigator.onLine !== false) {
          active.current = null;
          publishing.current = false;
          void send(selected, false);
          return;
        }
        resume.current = () => { retryPending(message.id); };
      }
      const mismatchedSession = reason instanceof MediaUploadError && reason.code === 'SIGNER_AUTH'
        && !discussionMediaUploadMatchesSession(selected.metadata.storageKey, selected.metadata.mimeType, browserSession);
      const errorText = mismatchedSession
        ? (browserSession ? 'Для повтора отправки этого вложения откройте Mezfit в Telegram.'
          : 'Для повтора отправки этого вложения откройте Mezfit в браузере.')
          + ' Или удалите вложение и добавьте его заново. (Код 6)'
        : describeSendError(reason, savingFile, controller.signal.aborted, browserSession);
      const failureCode = sendFailureCode(reason, savingFile, controller.signal.aborted);
      if (failureCode !== APP_ERROR_CODES.MEDIA_SEND_CANCELLED) {
        if (trace.fields.pipelineStage === 'local-bind') trace.fail('MEDIA_LOCAL_BIND_FAILED');
        trace.fields.sendMs = metric(performance.now() - sendStarted);
        reportVideoRecordingFailure(failureCode, 'media', {
          ...trace.snapshot(),
          mediaMimeType: selected.metadata.mimeType,
          mediaSizeBytes: String(selected.metadata.sizeBytes),
          ...(reason instanceof MediaUploadError ? {
            mediaUploadStage: reason.stage,
            mediaUploadStatus: reason.status === undefined ? undefined : String(reason.status),
          } : {}),
        }, repository.actorUserId);
      }
      if (command) {
        // Network failure is not a failed local save. Keep the private draft and
        // cached bytes for independent retry; free Messagebar for the next message.
        const detached = { ...selected, separate: command, restored: true };
        enqueuePending({ command, selected: detached, preview: URL.createObjectURL(selected.file), error: errorText });
        draft.detachMedia(command.id);
        setSelection(undefined); setOutgoing(undefined); setError(undefined); setPhase('idle');
      } else {
        setError(errorText);
        setPhase('failed');
      }
    } finally {
      if (active.current === controller) {
        publishing.current = false;
        active.current = null;
        if (controller.signal.aborted) {
          if (!command) {
            setError(describeSendError(new MediaUploadError('CANCELLED'), false, true));
            setPhase('failed');
          }
        }
      }
    }
  }

  async function remove() {
    if (active.current) return;
    resume.current = null;
    const controller = new AbortController();
    active.current = controller;
    setPhase('clearing');
    try {
      if (selection?.separate) await repository.discardDraft?.(selection.separate.threadId, selection.separate.id);
      else await draft.clearMedia(selection?.restored);
      const removed = selection?.metadata ?? draft.media;
      if (removed?.preview && (!selection?.separate || repository.discardDraft)) {
        await discardUnpublishedDiscussionPhoto(repository.actorUserId, removed.storageKey).catch(() => undefined);
      }
      if (active.current !== controller) return;
      setSelection(undefined); setOutgoing(undefined); setError(undefined); setPhase('idle');
    } catch {
      if (active.current === controller) { setError('Не удалось убрать вложение'); setPhase('failed'); }
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  function retryPending(id: string) {
    const entry = pendingRef.current.find(row => row.command.id === id);
    if (!enabledRef.current || !entry?.selected || active.current || photoSend.current || photos.length || selectionRef.current) return;
    updatePending(pendingRef.current.filter(row => row.command.id !== id));
    if (entry.preview) URL.revokeObjectURL(entry.preview);
    setSelection(entry.selected);
    void send(entry.selected);
  }

  async function removePending(id: string) {
    const entry = pendingRef.current.find(row => row.command.id === id);
    if (!entry || !repository.discardDraft || (entry.command.draftMedia?.preview && active.current)) return;
    try {
      await repository.discardDraft(entry.command.threadId, entry.command.id);
      if (entry.command.draftMedia?.preview) {
        await discardUnpublishedDiscussionPhoto(repository.actorUserId, entry.command.draftMedia.storageKey).catch(() => undefined);
      }
      updatePending(pendingRef.current.filter(row => row.command.id !== id));
      if (entry.preview) URL.revokeObjectURL(entry.preview);
    } catch {
      updatePending(pendingRef.current.map(row => row.command.id === id
        ? { ...row, error: 'Не удалось отменить отправку. Повторите попытку.' } : row));
    }
  }

  return { selection, preview, outgoing, pendingMedia, published, setPublished, phase, videoProgress, error, choose, chooseVoice, sendVideoNote, send, remove,
    photos, choosePhotos, removePhoto, sendPhotos, sendingPhotos,
    retryPending, removePending, cancel: () => { resume.current = null; if (!publishing.current) active.current?.abort(); } };
}
