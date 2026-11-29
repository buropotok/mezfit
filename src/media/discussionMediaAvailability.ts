import { DISCUSSION_MEDIA_KEY_PATTERN } from '../../shared/discussion-media-limits';

/** Enable only after the browser media broker and both signers are deployed. */
export function discussionMediaAvailableForSession(browserSession?: boolean): boolean {
  return !browserSession || import.meta.env.VITE_DISCUSSION_BROWSER_MEDIA_ENABLED === 'true';
}

/** Committed keys cannot be rewritten when switching auth channels. */
export function discussionMediaUploadMatchesSession(storageKey: string, mimeType: string, browserSession: boolean): boolean {
  const match = DISCUSSION_MEDIA_KEY_PATTERN.exec(storageKey);
  if (!match || match[0] !== storageKey) return false;
  return browserSession ? Boolean(match[1]) : !match[1] || Boolean(match[2]) || mimeType.startsWith('image/');
}
