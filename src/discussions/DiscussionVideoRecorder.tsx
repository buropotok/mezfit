import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button } from 'konsta/react';
import { FloatingActionButton, Icon } from '../ui';
import { LiquidPopover } from '../ui/LiquidPopover';
import { useRecordingCountdown } from '../video-note/useRecordingCountdown';
import { Text } from '../ui/primitives';
import { useVideoNoteRecorder, type VideoNoteRecording } from '../video-note/useVideoNoteRecorder';
import type { VideoNoteFacingMode } from '../video-note/useVideoNoteCameraSession';
import { DiscussionMediaStage } from './DiscussionMediaStage';
import { DiscussionVideoReview } from './DiscussionVideoReview';
import { shouldShowWebViewUpdate, VideoWebViewUpdatePopover } from '../video-note/VideoWebViewUpdatePopover';
import { usesSensorCameraDimensions, VIDEO_RECORDING_PROFILES } from '../video-note/video-recording-profile';
import { hasCameraFrame, matchesCameraOrientation } from '../video-note/camera-orientation';

const topControls: CSSProperties = { top: 'calc(1rem + var(--discussion-media-safe-top))', bottom: 'auto' };
const bottomControls: CSSProperties = { bottom: 'calc(1rem + var(--discussion-media-safe-bottom))' };
const leftControl: CSSProperties = { left: 'calc(1rem + var(--discussion-media-safe-left))' };
const rightControl: CSSProperties = { right: 'calc(1rem + var(--discussion-media-safe-right))' };
const centerControl: CSSProperties = { ...bottomControls, right: '50%', translate: '50% 0' };
const switchWithGallery: CSSProperties = {
  right: 'var(--discussion-camera-switch-right)',
  bottom: 'var(--discussion-camera-switch-bottom)',
};
const recordIconSize = { width: 28, height: 28 };

interface Props {
  nativeCaptureOnTimeout?: boolean;
  onCancel: () => void;
  onGallery?: () => void;
  onUse: (file: File) => void;
  onTrimFallback?: (message: string) => void;
}

function phoneVideoProfile(): 'portrait' | 'landscape' {
  const orientation = window.screen.orientation?.type;
  if (orientation) return orientation.startsWith('portrait') ? 'portrait' : 'landscape';
  return (window.matchMedia?.('(orientation: portrait)').matches ?? (window.innerHeight >= window.innerWidth))
    ? 'portrait' : 'landscape';
}

export function DiscussionVideoRecorder({ nativeCaptureOnTimeout, onCancel, onGallery, onUse, onTrimFallback }: Props) {
  const [profile] = useState(phoneVideoProfile);
  const [selectedFacing, setSelectedFacing] = useState<VideoNoteFacingMode | null>(null);
  const [clip, setClip] = useState<VideoNoteRecording | null>(null);
  const cameraPreview = useRef<HTMLVideoElement>(null);
  const nativeCamera = useRef<HTMLInputElement>(null);
  const { start, stop, stream, status, error, elapsedMs, stopTimedOut, unsupportedFormat, dismissUnsupportedFormat } =
    useVideoNoteRecorder(setClip, profile, true);
  const canUseNativeCamera = nativeCaptureOnTimeout && usesSensorCameraDimensions();
  const showWebViewUpdate = shouldShowWebViewUpdate(unsupportedFormat);
  const delayTrigger = useRef<HTMLElement>(null);
  const [delayOpen, setDelayOpen] = useState(false);
  const [delayPresented, setDelayPresented] = useState(false);
  const facing = selectedFacing ?? 'environment';
  const actualFacing = stream?.getVideoTracks()[0]?.getSettings?.().facingMode ?? facing;
  const nextFacing = actualFacing === 'user' ? 'environment' : 'user';
  const beginRecording = () => {
    void start(facing, false, {
      video: cameraPreview.current,
      profile: phoneVideoProfile(),
      requireFacing: selectedFacing !== null,
      recordExistingPreview: true,
    });
  };
  const checkPreviewOrientation = () => {
    const video = cameraPreview.current;
    if (status !== 'idle' || !stream || !video || !hasCameraFrame(video, stream)) return;
    const orientation = phoneVideoProfile();
    if (!matchesCameraOrientation(video, orientation)) {
      void start(facing, true, { video, profile: orientation, requireFacing: selectedFacing !== null });
    }
  };
  const countdown = useRecordingCountdown(beginRecording);
  const countingDown = countdown.remaining !== null;
  const maxSeconds = VIDEO_RECORDING_PROFILES[profile].maxDurationMs / 1000;

  const enableCamera = () => {
    void start(facing, true, { video: cameraPreview.current, profile: phoneVideoProfile(), requireFacing: selectedFacing !== null });
  };
  useEffect(() => {
    if (!clip) {
      void start(facing, true, { video: cameraPreview.current, profile: phoneVideoProfile(), requireFacing: selectedFacing !== null });
    }
  }, [clip, facing, selectedFacing, start]);

  useEffect(() => {
    const element = cameraPreview.current;
    if (!element) return;
    element.srcObject = stream;
    if (stream) void element.play()?.catch(() => { /* The recording check reports a stalled preview. */ });
    return () => { element.srcObject = null; };
  }, [stream, clip]);

  const seconds = Math.floor(elapsedMs / 1000);
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const inProgress = status === 'recording' || status === 'processing' || status === 'requesting' || countingDown;

  useEffect(() => {
    if (inProgress || !stream || clip) setDelayOpen(false);
  }, [inProgress, stream, clip]);

  const canDelay = useRef(false);
  canDelay.current = !inProgress && !clip && status === 'idle' && Boolean(stream);

  return <DiscussionMediaStage label="Запись видео" className="discussion-video-recorder" fullscreen>
    {clip
      ? <DiscussionVideoReview key="preview" clip={clip} onUse={onUse} onTrimFallback={onTrimFallback} profile={profile}
        confirmStyle={{ ...topControls, ...rightControl }} retakeStyle={{ ...centerControl, ...topControls }}
        onRetake={() => setClip(null)} />
      : <video key="camera" ref={cameraPreview} autoPlay muted playsInline aria-label="Изображение с камеры"
        onLoadedData={checkPreviewOrientation} onResize={checkPreviewOrientation} />}
    {canUseNativeCamera && <input ref={nativeCamera} type="file" accept="video/*" capture={facing} hidden onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) onUse(file);
    }} />}
    <FloatingActionButton label="Назад" icon="arrow-left" placement="left" style={{ ...topControls, ...leftControl }} onClick={onCancel} />
    {countingDown && <Text variant="headline" role="status" className="discussion-video-recorder__status">
      Запись через {countdown.remaining} сек.
    </Text>}
    {countingDown && <FloatingActionButton label="Отменить отсчёт" icon="x" style={centerControl} onClick={countdown.cancel} />}
    {error && !showWebViewUpdate && <Text variant="footnote" role="alert" className="discussion-video-recorder__status">{error}</Text>}
    {status === 'requesting' && <Text variant="footnote" role="status" className="discussion-video-recorder__status">Подключаем камеру…</Text>}
    {status === 'processing' && <Text variant="footnote" role="status" className="discussion-video-recorder__status">Готовим видео…</Text>}
    {status === 'recording' && <Text variant="footnote" className="discussion-video-recorder__status">{time} / {Math.floor(maxSeconds / 60)}:00</Text>}
    {status === 'recording' && <FloatingActionButton label="Остановить запись" style={centerControl} onClick={() => void stop()}>
      <Icon name="player-stop" className="discussion-video-recorder__record-icon" style={recordIconSize} />
    </FloatingActionButton>}
    <LiquidPopover isOpen={delayOpen && !inProgress && !clip && Boolean(stream)} onOpenChange={setDelayOpen}
      triggerRef={delayTrigger} onPresentationChange={setDelayPresented} label="Задержка записи" layout="menu"
      items={[5, 10, 15].map(seconds => ({ id: String(seconds), label: `${seconds} сек.`, onSelect: () => {
        if (!canDelay.current) return;
        setDelayOpen(false);
        countdown.schedule(seconds);
      } }))}
      trigger={<FloatingActionButton ref={delayTrigger} label="Отложенная запись" icon="history" placement="left"
        isShown={!inProgress && !clip && status === 'idle' && Boolean(stream)}
        style={{ ...bottomControls, ...leftControl, visibility: delayPresented ? 'hidden' : undefined }} />} />
    {!inProgress && !clip && <>
      {onGallery && <FloatingActionButton label="Выбрать из галереи" disabled={delayOpen} icon="photo" style={{ ...bottomControls, ...rightControl }} onClick={onGallery} />}
      <FloatingActionButton label={nextFacing === 'user' ? 'Переключить на фронтальную камеру' : 'Переключить на заднюю камеру'}
        icon="camera-rotate" disabled={delayOpen || delayPresented}
        className={onGallery ? 'discussion-video-recorder__switch-with-gallery' : undefined}
        style={onGallery ? switchWithGallery : { ...bottomControls, ...rightControl }} onClick={() => setSelectedFacing(nextFacing)} />
      {canUseNativeCamera && stopTimedOut ? <div style={{ ...centerControl, position: 'absolute', zIndex: 2 }}>
        <Button rounded onClick={() => nativeCamera.current?.click()}>Камера iPhone</Button>
      </div> : stream && status === 'idle'
        ? <FloatingActionButton label="Начать запись" disabled={delayOpen} style={centerControl} onClick={beginRecording}>
          <Icon name="record-circle" className="discussion-video-recorder__record-icon" style={recordIconSize} />
        </FloatingActionButton>
        : <FloatingActionButton label="Включить камеру" icon="video" style={centerControl} onClick={enableCamera} />}
    </>}
    {showWebViewUpdate && <VideoWebViewUpdatePopover onClose={dismissUnsupportedFormat} />}
  </DiscussionMediaStage>;
}
