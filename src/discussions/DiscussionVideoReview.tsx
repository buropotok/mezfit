import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { APP_ERROR_CODES, withErrorCode } from '../../shared/app-error-codes';
import { Button, FloatingActionButton, Text } from '../ui';
import { inspectVideoTrim, MIN_VIDEO_TRIM_SECONDS, trimRecordedMp4,
  type VideoTrimInfo, type VideoTrimRange } from '../media/videoTrim';
import type { VideoNoteRecording } from '../video-note/useVideoNoteRecorder';
import { reportVideoRecordingFailure } from '../video-note/video-recording-diagnostics';
import type { VideoRecordingProfile } from '../video-note/video-recording-profile';
import { trimRecordedWebm } from '../media/videoTrimWebm';
import { useVideoTrimFilmstrip, VIDEO_TRIM_FRAME_COUNT } from './useVideoTrimFilmstrip';
import './discussion-video-review.css';

function videoTime(seconds: number) {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')},${tenths % 10}`;
}

export function DiscussionVideoReview({ clip, onUse, onRetake, onTrimFallback, prepare, profile = 'portrait', confirmStyle, retakeStyle }: {
  clip: Omit<VideoNoteRecording, 'durationMs'> & { durationMs?: VideoNoteRecording['durationMs'] };
  onUse: (file: File) => void;
  onRetake?: () => void;
  onTrimFallback?: (message: string) => void;
  prepare?: (range: VideoTrimRange | undefined, signal: AbortSignal) => Promise<File>;
  profile?: VideoRecordingProfile;
  confirmStyle: CSSProperties;
  retakeStyle?: CSSProperties;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const playAfterSeek = useRef(false);
  const exportRequest = useRef<AbortController | null>(null);
  const submitted = useRef(false);
  const [url, setUrl] = useState<string>();
  const [info, setInfo] = useState<VideoTrimInfo>();
  const [range, setRange] = useState<VideoTrimRange>({ start: 0, end: 0 });
  const [cursor, setCursor] = useState(0);
  const [inspecting, setInspecting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const frames = useVideoTrimFilmstrip(url, info?.duration ?? 0);

  useEffect(() => {
    const src = URL.createObjectURL(clip.blob);
    setUrl(src);
    const controller = new AbortController();
    void inspectVideoTrim(clip.blob, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setInfo(result);
      setRange({ start: 0, end: result.duration });
      setInspecting(false);
    }, () => {
      if (!controller.signal.aborted) {
        setInspecting(false);
        if (clip.mimeType === 'video/webm') reportVideoRecordingFailure('WEBM_TRIM_INSPECTION_FAILED', profile);
        reportVideoRecordingFailure(APP_ERROR_CODES.MEDIA_REVIEW_INSPECTION_FAILED, 'media', { mediaMimeType: clip.mimeType });
        setError(withErrorCode(prepare ? 'Не удалось прочитать длительность для обрезки.'
          : 'Обрезка этой записи недоступна. Можно использовать исходное видео.', APP_ERROR_CODES.MEDIA_REVIEW_INSPECTION_FAILED));
      }
    });
    return () => {
      controller.abort();
      exportRequest.current?.abort();
      URL.revokeObjectURL(src);
    };
  }, [clip, profile, prepare]);

  const seek = (time: number) => {
    if (!video.current) return;
    playAfterSeek.current = false;
    video.current.pause();
    video.current.currentTime = time;
    setCursor(time);
  };
  const submit = (file: File) => {
    if (submitted.current) return;
    submitted.current = true;
    onUse(file);
  };
  const deliver = (blob: Blob, mimeType: string) => submit(new File([blob], mimeType === 'video/webm' ? 'Видео.webm'
    : mimeType === 'video/quicktime' ? 'Видео.mov' : 'Видео.mp4', { type: mimeType }));
  const useOriginal = () => { if (!exportRequest.current) deliver(clip.blob, clip.mimeType); };
  const confirm = async () => {
    if (exportRequest.current || submitted.current) return;
    const selection = info && (range.start > 0 || range.end < info.duration) ? range : undefined;
    if (!prepare && !selection) {
      useOriginal();
      return;
    }
    const controller = new AbortController();
    exportRequest.current = controller;
    setBusy(true);
    setError('');
    try {
      if (prepare) {
        const file = await prepare(selection, controller.signal);
        if (!controller.signal.aborted) submit(file);
      } else if (info && selection && clip.mimeType === 'video/webm') {
        const result = await trimRecordedWebm(clip.blob, info, range, controller.signal, reason => {
          if (controller.signal.aborted) return;
          reportVideoRecordingFailure('WEBM_EXACT_TRIM_FAILED', profile, {
            trimFallbackCause: reason, trimRequested: range.start.toFixed(3) + '..' + range.end.toFixed(3),
            selectedFormat: 'video/webm',
          });
        });
        if (!controller.signal.aborted) {
          if (result.mode === 'keyframe') {
            reportVideoRecordingFailure('WEBM_KEYFRAME_FALLBACK', profile, {
              selectedFormat: 'video/webm', trimRequested: range.start.toFixed(3) + '..' + range.end.toFixed(3),
            });
            onTrimFallback?.('На вашем устройстве возможна обрезка только по ключевым кадрам');
          }
          deliver(result.blob, 'video/webm');
        }
      } else if (info && selection) {
        const blob = await trimRecordedMp4(clip.blob, info, range, controller.signal);
        if (!controller.signal.aborted) deliver(blob, 'video/mp4');
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (!prepare && clip.mimeType === 'video/webm') reportVideoRecordingFailure('WEBM_TRIM_FAILED', profile, {
          selectedFormat: 'video/webm', trimRequested: range.start.toFixed(3) + '..' + range.end.toFixed(3),
        });
        reportVideoRecordingFailure(APP_ERROR_CODES.MEDIA_REVIEW_TRIM_FAILED, 'media', { mediaMimeType: clip.mimeType });
        const durationLimit = reason && typeof reason === 'object' && 'code' in reason && reason.code === 'VIDEO_DURATION';
        setError(withErrorCode(durationLimit ? 'Выберите отрезок длиной до 3 минут.'
          : prepare ? 'Не удалось подготовить видео. Попробуйте ещё раз.'
          : 'Не удалось обрезать видео. Исходная запись доступна.', APP_ERROR_CODES.MEDIA_REVIEW_TRIM_FAILED));
      }
    } finally {
      if (exportRequest.current === controller) exportRequest.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  const duration = info?.duration ?? 0;
  const trimReady = info && duration > MIN_VIDEO_TRIM_SECONDS;
  const trimmedPreview = Boolean(trimReady && (range.start > 0 || range.end < duration));
  const timelineStyle = {
    '--trim-start': `${duration ? range.start / duration * 100 : 0}%`,
    '--trim-end': `${duration ? range.end / duration * 100 : 100}%`,
    '--trim-cursor': `${duration ? Math.min(cursor, duration) / duration * 100 : 0}%`,
  } as CSSProperties;

  return <>
    <div className="discussion-video-review">
      <video ref={video} src={url} controls controlsList="nofullscreen" playsInline aria-label="Предпросмотр записи"
        onPlay={event => {
          if (!trimmedPreview) return;
          const player = event.currentTarget;
          const outside = player.currentTime < range.start || player.currentTime >= range.end;
          if (!outside && !player.seeking) return;
          // Native Play can arrive while the previous frame is still on screen.
          player.pause();
          playAfterSeek.current = true;
          if (outside) player.currentTime = range.start;
        }}
        onSeeked={event => {
          const player = event.currentTarget;
          if (!playAfterSeek.current || player.seeking) return;
          playAfterSeek.current = false;
          // If the WebView rejects the resume, the native Play button remains usable.
          if (player.currentTime >= range.start && player.currentTime < range.end) {
            void player.play().catch(() => {});
          }
        }}
        onError={event => {
          playAfterSeek.current = false;
          reportVideoRecordingFailure(APP_ERROR_CODES.MEDIA_REVIEW_PLAYBACK_FAILED, 'media', {
            mediaMimeType: clip.mimeType,
            mediaSizeBytes: String(clip.blob.size),
            mediaErrorCode: String(event.currentTarget.error?.code ?? 0),
            mediaReadyState: String(event.currentTarget.readyState),
            mediaNetworkState: String(event.currentTarget.networkState),
          });
          setError(withErrorCode('Не удалось воспроизвести записанное видео на этом устройстве.', APP_ERROR_CODES.MEDIA_REVIEW_PLAYBACK_FAILED));
        }}
        onTimeUpdate={event => {
          const player = event.currentTarget;
          if (trimmedPreview && !player.paused && !player.seeking) {
            if (player.currentTime < range.start) {
              player.currentTime = range.start;
            } else if (player.currentTime >= range.end) {
              seek(range.end);
              return;
            }
          }
          setCursor(player.currentTime);
        }} />
      <div className="discussion-video-review__footer">
        {trimReady && <>
          <div className="discussion-video-trim" style={timelineStyle}>
            <div className="discussion-video-trim__frames" aria-hidden="true">
              {Array.from({ length: VIDEO_TRIM_FRAME_COUNT }, (_, index) =>
                <span key={index}>{frames[index] && <img src={frames[index]} alt="" />}</span>)}
            </div>
            <div className="discussion-video-trim__selection" aria-hidden="true" />
            <div className="discussion-video-trim__cursor" aria-hidden="true" />
            <input type="range" className="discussion-video-trim__seek" min={0} max={duration} step="any"
              aria-label="Перемотка видео" aria-valuetext={videoTime(cursor)} disabled={busy}
              value={Math.min(cursor, duration)} onChange={event => {
                seek(Math.min(range.end, Math.max(range.start, Number(event.currentTarget.value))));
              }} />
            <input type="range" className="discussion-video-trim__start" min={0} max={duration} step="any"
              aria-label="Начало отрезка" aria-valuetext={videoTime(range.start)} disabled={busy} value={range.start}
              onChange={event => {
                const start = Math.max(0, Math.min(range.end - MIN_VIDEO_TRIM_SECONDS, Number(event.currentTarget.value)));
                setRange({ start, end: range.end });
                seek(start);
              }} />
            <input type="range" className="discussion-video-trim__end" min={0} max={duration} step="any"
              aria-label="Конец отрезка" aria-valuetext={videoTime(range.end)} disabled={busy} value={range.end}
              onChange={event => {
                const end = Math.min(duration, Math.max(range.start + MIN_VIDEO_TRIM_SECONDS, Number(event.currentTarget.value)));
                setRange({ start: range.start, end });
                seek(end);
              }} />
          </div>
          <Text variant="caption" className="discussion-video-trim__times">{videoTime(range.start)} — {videoTime(range.end)}</Text>
        </>}
        {prepare && inspecting && <Text variant="footnote" role="status">Определяем длительность видео…</Text>}
        {busy && <Text variant="footnote" role="status">Готовим видео…</Text>}
        {error && <Text variant="footnote" role="alert">{error}</Text>}
        {error && info && !prepare && <Button size="compact" onClick={useOriginal}>Использовать оригинал</Button>}
      </div>
    </div>
    {onRetake && <FloatingActionButton label="Удалить запись и записать заново" icon="x" style={retakeStyle} disabled={busy} onClick={onRetake} />}
    <FloatingActionButton label="Использовать видео" icon="check" style={confirmStyle} disabled={!url || busy || (Boolean(prepare) && inspecting)} onClick={() => void confirm()} />
  </>;
}
