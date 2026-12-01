// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  getVideoHardwareAccelerationPreference, setVideoHardwareAccelerationPreference,
} from '../media/videoHardwareAccelerationPreference';
import {
  getVideoRecordingFormatPreference, setVideoRecordingFormatPreference,
} from '../video-note/video-recording-format-preference';
import { VideoHardwareAccelerationControl } from './VideoHardwareAccelerationControl';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('defaults to Auto when the preference is missing, invalid or unreadable', () => {
  expect(getVideoHardwareAccelerationPreference()).toBe('no-preference');
  localStorage.setItem('mezfit.video-hardware-acceleration-v1', 'prefer-software');
  expect(getVideoHardwareAccelerationPreference()).toBe('no-preference');

  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  expect(getVideoHardwareAccelerationPreference()).toBe('no-preference');
  expect(setVideoHardwareAccelerationPreference('prefer-hardware')).toBe(false);
});

it('uses the existing Range to persist each mode independently of the recording format', () => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('pointer-events-none') ? 20 : 200;
  });
  setVideoRecordingFormatPreference('webm');
  const { unmount } = render(<VideoHardwareAccelerationControl />);
  const slider = screen.getByRole<HTMLInputElement>('slider', { name: /Аппаратное ускорение видео/ });
  expect(slider.value).toBe('0');
  fireEvent.change(slider, { target: { value: '1' } });
  expect(getVideoHardwareAccelerationPreference()).toBe('prefer-hardware');
  unmount();

  render(<VideoHardwareAccelerationControl />);
  const reopened = screen.getByRole<HTMLInputElement>('slider', { name: /Аппаратное ускорение видео/ });
  expect(reopened.value).toBe('1');
  fireEvent.change(reopened, { target: { value: '0' } });
  expect(getVideoHardwareAccelerationPreference()).toBe('no-preference');
  expect(getVideoRecordingFormatPreference()).toBe('webm');
});
