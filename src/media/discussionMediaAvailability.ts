/** Enable only after the browser media broker and both signers are deployed. */
export function discussionMediaAvailableForSession(browserSession?: boolean): boolean {
  return !browserSession || import.meta.env.VITE_DISCUSSION_BROWSER_MEDIA_ENABLED === 'true';
}
