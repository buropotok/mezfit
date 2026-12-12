import type { Ref } from 'react';
import { isNativeAndroid } from '../platform/capacitor';
import { usesSensorCameraDimensions } from '../video-note/video-recording-profile';

export function usesSystemDiscussionVideoCapture(): boolean {
  return isNativeAndroid() || usesSensorCameraDimensions();
}

export function DiscussionSystemVideoInput({ inputRef, onFile }: {
  inputRef: Ref<HTMLInputElement>;
  onFile: (file: File) => void;
}) {
  return <input type="file" hidden ref={inputRef} accept="video/*" capture="environment"
    onChange={event => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (file) onFile(file);
    }} />;
}
