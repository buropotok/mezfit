import type { Ref } from 'react';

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
