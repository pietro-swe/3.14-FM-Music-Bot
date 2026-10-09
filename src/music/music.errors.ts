/** An error whose message is safe and meant to be shown to the Discord user. */
export class MusicError extends Error {
  override name = 'MusicError';
}
