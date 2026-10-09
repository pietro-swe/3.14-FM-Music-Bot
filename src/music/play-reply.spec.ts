import { playReply } from './play-reply.js';
import type { Track } from './track.js';
import { PLAYLIST_LIMIT } from './youtube.service.js';

const track = (title: string): Track => ({
  url: `https://www.youtube.com/watch?v=${title}`,
  title,
  durationSec: 212,
  requestedBy: 'Alice',
  hasOpusAudio: true,
});
const tracks = (n: number) =>
  Array.from({ length: n }, (_, i) => track(`t${i + 1}`));

describe('playReply', () => {
  it('announces a video playing now', () => {
    expect(
      playReply({ kind: 'video', track: track('Song'), position: 0 }),
    ).toBe('▶️ Tocando agora: **Song** `3:32`');
  });

  it('announces a queued video with its position', () => {
    expect(
      playReply({ kind: 'video', track: track('Song'), position: 3 }),
    ).toBe('➕ **Song** `3:32` adicionada na posição **3** da fila.');
  });

  it('announces a playlist that started playing', () => {
    expect(
      playReply({
        kind: 'playlist',
        title: 'Mix',
        totalCount: 5,
        tracks: tracks(5),
        position: 0,
      }),
    ).toBe(
      '▶️ Tocando agora: **t1** `3:32`\n📃 Playlist **Mix**: mais 4 música(s) na fila.',
    );
  });

  it('announces a queued playlist with its positions', () => {
    expect(
      playReply({
        kind: 'playlist',
        title: 'Mix',
        totalCount: 3,
        tracks: tracks(3),
        position: 2,
      }),
    ).toBe(
      '📃 Playlist **Mix**: 3 música(s) adicionada(s) à fila (posições 2–4).',
    );
  });

  it('mentions the limit when the playlist was cut', () => {
    const reply = playReply({
      kind: 'playlist',
      title: 'Big',
      totalCount: 438,
      tracks: tracks(PLAYLIST_LIMIT),
      position: 1,
    });

    expect(reply).toContain(
      `Só as primeiras ${PLAYLIST_LIMIT} entram na fila; a playlist tem 438.`,
    );
  });

  it('escapes markdown in titles', () => {
    expect(
      playReply({ kind: 'video', track: track('**bold**'), position: 0 }),
    ).toContain('\\*\\*bold\\*\\*');
  });
});
