// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { KonstaProvider } from 'konsta/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscussionMedia } from './DiscussionMedia';
import { DiscussionVideoNote } from './DiscussionVideoNote';
import * as capacitorPlatform from '../platform/capacitor';
import * as videoOrientation from '../media/videoOrientation';

const full = 'https://media.example/full/video-id';
const preview = 'https://media.example/preview/video-id';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('renders a static video cover in chat and opens the viewer only on activation', () => {
  const open = vi.fn();
  const { container } = render(<KonstaProvider theme="ios" dark>
    <DiscussionMedia src={full} mode="thumbnail" type="video" durationSeconds={17} videoPreview={{ src: preview }} onOpen={open} />
  </KonstaProvider>);
  expect(container.querySelector('video')).toBeNull();
  expect(screen.getByAltText('Обложка видео').getAttribute('src')).toBe(preview);
  expect(screen.getByText('0:17')).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('link', { name: 'Открыть видео' }));
  expect(open).toHaveBeenCalledOnce();
});

it('uses the portrait frame proportions for a stored cover and an older attachment', async () => {
  vi.spyOn(videoOrientation, 'readVideoOrientation').mockResolvedValue({ width: 720, height: 1280, rotation: 0 });
  const { container } = render(<KonstaProvider theme="ios" dark>
    <DiscussionMedia src={full} mode="thumbnail" type="video" videoPreview={{ src: preview }} />
    <DiscussionMedia src={full} mode="thumbnail" type="video" />
  </KonstaProvider>);
  const cover = screen.getByAltText('Обложка видео');
  Object.defineProperties(cover, { naturalWidth: { value: 270 }, naturalHeight: { value: 480 } });
  fireEvent.load(cover);
  const video = container.querySelector('video');
  if (!video) throw new Error('Missing cover video');
  Object.defineProperties(video, { videoWidth: { value: 720 }, videoHeight: { value: 1280 }, duration: { value: 4 } });
  fireEvent.loadedMetadata(video);

  for (const media of [cover, video]) {
    expect(media.closest<HTMLElement>('[data-video-cover]')?.style.getPropertyValue('--discussion-cover-ratio')).toBe('0.5625');
  }
  expect(video.currentTime).toBe(3);
  await waitFor(() => expect(video.style.visibility).toBe(''));
});

it('opens Android videos with Mezfit controls and preserves explicitly requested stop frames', () => {
  vi.spyOn(capacitorPlatform, 'isNativeAndroid').mockReturnValue(true);
  const { container, rerender } = render(<KonstaProvider theme="ios" dark>
    <DiscussionMedia src={full} mode="viewer" type="video" />
  </KonstaProvider>);
  const video = container.querySelector('video');
  if (!video) throw new Error('Missing viewer video');
  expect(video.poster).toMatch(/^data:image\/gif/);
  expect(video.autoplay).toBe(true);
  expect(video.controls).toBe(false);

  rerender(<KonstaProvider theme="ios" dark>
    <DiscussionMedia src={full} mode="viewer" type="video" startAt={4.5} />
  </KonstaProvider>);
  Object.defineProperty(video, 'duration', { value: 12 });
  fireEvent.loadedMetadata(video);
  expect(video.autoplay).toBe(false);
  expect(video.currentTime).toBe(4.5);
});

it('attaches video-note Full in the opening gesture and detaches it on collapse', () => {
  const playedSources: Array<string | null> = [];
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    playedSources.push(this.getAttribute('src'));
    return Promise.resolve();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  render(<DiscussionVideoNote src={full} durationSeconds={17} preview={{ src: preview }} />);
  const video = screen.getByLabelText('Записанный видеокружок');
  expect(video.getAttribute('src')).toBeNull();
  expect(screen.getByAltText('Обложка видеокружка').getAttribute('src')).toBe(preview);
  fireEvent.click(screen.getByRole('button', { name: 'Открыть видеокружок' }));
  expect(playedSources).toEqual([full]);
  expect(video.getAttribute('src')).toBe(full);
  fireEvent.pointerDown(document.body);
  expect(video.getAttribute('src')).toBeNull();
  expect(load).toHaveBeenCalledOnce();
  expect(screen.getByAltText('Обложка видеокружка')).toBeTruthy();
});
