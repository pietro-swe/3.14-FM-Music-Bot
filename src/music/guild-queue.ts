import type { Track } from './track.js';

/**
 * Upcoming tracks of a guild. The track currently playing is not stored here.
 * Positions are 1-based, matching what users see in `/queue`.
 */
export class GuildQueue {
  private readonly tracks: Track[] = [];

  get size(): number {
    return this.tracks.length;
  }

  /** Adds a track to the end and returns its position. */
  enqueue(track: Track): number {
    this.tracks.push(track);
    return this.tracks.length;
  }

  dequeue(): Track | undefined {
    return this.tracks.shift();
  }

  removeLast(): Track | undefined {
    return this.tracks.pop();
  }

  removeAt(position: number): Track | undefined {
    if (
      !Number.isInteger(position) ||
      position < 1 ||
      position > this.tracks.length
    ) {
      return undefined;
    }
    return this.tracks.splice(position - 1, 1)[0];
  }

  includes(track: Track): boolean {
    return this.tracks.includes(track);
  }

  /** Swaps `track` (by identity) for `next`, keeping its position. */
  replace(track: Track, next: Track): boolean {
    const index = this.tracks.indexOf(track);
    if (index === -1) return false;
    this.tracks[index] = next;
    return true;
  }

  /** Removes `track` (by identity). */
  delete(track: Track): boolean {
    const index = this.tracks.indexOf(track);
    if (index === -1) return false;
    this.tracks.splice(index, 1);
    return true;
  }

  list(): readonly Track[] {
    return [...this.tracks];
  }

  clear(): void {
    this.tracks.length = 0;
  }
}
