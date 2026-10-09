import { escapeMarkdown } from 'discord.js';
import { trackLabel } from './format.js';
import type { PlayResult } from './music.service.js';
import { PLAYLIST_LIMIT } from './youtube.service.js';

/** The `/play` response for what was played or queued. */
export function playReply(result: PlayResult): string {
  if (result.kind === 'video') {
    const { track, position } = result;
    return position === 0
      ? `▶️ Tocando agora: ${trackLabel(track)}`
      : `➕ ${trackLabel(track)} adicionada na posição **${position}** da fila.`;
  }

  const { title, tracks, totalCount, position } = result;
  const name = `📃 Playlist **${escapeMarkdown(title)}**`;
  const lines =
    position === 0
      ? [
          `▶️ Tocando agora: ${trackLabel(tracks[0])}`,
          `${name}: mais ${tracks.length - 1} música(s) na fila.`,
        ]
      : [
          `${name}: ${tracks.length} música(s) adicionada(s) à fila (posições ${position}–${position + tracks.length - 1}).`,
        ];
  if (totalCount > PLAYLIST_LIMIT) {
    lines.push(
      `Só as primeiras ${PLAYLIST_LIMIT} entram na fila; a playlist tem ${totalCount}.`,
    );
  }
  return lines.join('\n');
}
