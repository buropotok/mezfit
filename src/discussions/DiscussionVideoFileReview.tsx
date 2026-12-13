import { useCallback, useMemo } from 'react';
import { FloatingActionButton } from '../ui';
import type { VideoTrimRange } from '../media/videoTrim';
import { prepareAndroidDiscussionVideo } from '../platform/android-discussion-media';
import { DiscussionMediaStage } from './DiscussionMediaStage';
import { DiscussionVideoReview } from './DiscussionVideoReview';
import { discussionMediaInputMime } from './discussion-media-file';

const top = 'calc(1rem + var(--discussion-media-safe-top))';
const cancelStyle = { top, bottom: 'auto', left: 'calc(1rem + var(--discussion-media-safe-left))' };
const confirmStyle = { top, bottom: 'auto', right: 'calc(1rem + var(--discussion-media-safe-right))' };

export function DiscussionVideoFileReview({ file, fromGallery, onCancel, onUse }: {
  file: File;
  fromGallery: boolean;
  onCancel: () => void;
  onUse: (file: File) => void;
}) {
  const clip = useMemo(() => ({ blob: file, mimeType: discussionMediaInputMime(file) ?? file.type }), [file]);
  const prepare = useCallback((range: VideoTrimRange | undefined, signal: AbortSignal) => {
    if (!fromGallery && !range) return Promise.resolve(file);
    const input = file.type === clip.mimeType ? file : new File([file], file.name, { type: clip.mimeType });
    return prepareAndroidDiscussionVideo(input, range, signal);
  }, [clip.mimeType, file, fromGallery]);

  return <DiscussionMediaStage label="Обрезка видео" fullscreen>
    <DiscussionVideoReview clip={clip} onUse={onUse} confirmStyle={confirmStyle} prepare={prepare} />
    <FloatingActionButton label="Отменить обрезку" icon="arrow-left" placement="left" style={cancelStyle} onClick={onCancel} />
  </DiscussionMediaStage>;
}
