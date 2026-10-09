/** An error whose message is safe and meant to be shown to the Discord user. */
export class MusicError extends Error {
  override name = 'MusicError';
}

/** YouTube refused the video (private, removed, age-restricted, ...). */
export class VideoUnavailableError extends MusicError {
  override name = 'VideoUnavailableError';

  constructor(readonly reason: string) {
    super(`Não consegui carregar esse vídeo: ${reason}`);
  }
}
