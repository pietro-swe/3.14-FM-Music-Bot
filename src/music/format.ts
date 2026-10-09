import { escapeMarkdown } from 'discord.js';
import type { Track } from './track.js';

/** `212` → `3:32`; `0` (no duration, e.g. live streams) → `ao vivo`. */
export function formatDuration(totalSeconds: number): string {
  if (totalSeconds <= 0) return 'ao vivo';
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60)
    .toString()
    .padStart(2, '0');
  return hours > 0
    ? `${hours}:${minutes.toString().padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const TITLE_MAX = 80;

/** `**Title** \`3:32\``, safe to embed in a Discord message. */
export function trackLabel(track: Track): string {
  return `**${escapeMarkdown(truncate(track.title, TITLE_MAX))}** \`${formatDuration(track.durationSec)}\``;
}
