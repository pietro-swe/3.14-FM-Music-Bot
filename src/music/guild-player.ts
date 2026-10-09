import {
  AudioPlayerStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  VoiceConnectionStatus,
  type AudioPlayer,
  type VoiceConnection,
} from '@discordjs/voice';
import { Logger } from '@nestjs/common';
import {
  escapeMarkdown,
  type GuildTextBasedChannel,
  type VoiceBasedChannel,
} from 'discord.js';
import { GuildQueue } from './guild-queue.js';
import { VideoUnavailableError } from './music.errors.js';
import type { Track } from './track.js';
import type { AudioStream, YoutubeService } from './youtube.service.js';

const CONNECT_TIMEOUT_MS = 20_000;
const RECONNECT_TIMEOUT_MS = 5_000;

export interface GuildPlayerOptions {
  youtube: YoutubeService;
  idleTimeoutMs: number;
  onDestroy: () => void;
}

export interface QueueSnapshot {
  current: Track | null;
  paused: boolean;
  upcoming: readonly Track[];
}

/** Voice connection, audio player and queue of a single guild. */
export class GuildPlayer {
  private readonly logger: Logger;
  private readonly queue = new GuildQueue();
  private readonly player: AudioPlayer = createAudioPlayer();
  private current: Track | null = null;
  private audio: AudioStream | null = null;
  private announceIn: GuildTextBasedChannel | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private destroyed = false;
  /** Background detail fetching; batches run one after another. */
  private hydration: Promise<void> = Promise.resolve();

  private constructor(
    private readonly connection: VoiceConnection,
    private readonly options: GuildPlayerOptions,
  ) {
    this.logger = new Logger(
      `${GuildPlayer.name}:${connection.joinConfig.guildId}`,
    );
    connection.subscribe(this.player);

    this.player.on(AudioPlayerStatus.Idle, () => this.onTrackEnd());
    this.player.on('error', (err) => {
      const track = err.resource.metadata as Track | null;
      this.logger.error(`Playback failed for ${track?.url}: ${err.message}`);
      this.announce(
        `❌ Não consegui tocar **${escapeMarkdown(track?.title ?? 'a música')}**, pulando.`,
      );
      // The player goes Idle after an error, which advances the queue.
    });

    connection.on(VoiceConnectionStatus.Disconnected, () => {
      // Discord may be moving us between channels; give it a moment to recover.
      Promise.race([
        entersState(
          connection,
          VoiceConnectionStatus.Signalling,
          RECONNECT_TIMEOUT_MS,
        ),
        entersState(
          connection,
          VoiceConnectionStatus.Connecting,
          RECONNECT_TIMEOUT_MS,
        ),
      ]).catch(() => this.destroy());
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => this.destroy());
  }

  static async connect(
    channel: VoiceBasedChannel,
    options: GuildPlayerOptions,
  ): Promise<GuildPlayer> {
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    try {
      await entersState(
        connection,
        VoiceConnectionStatus.Ready,
        CONNECT_TIMEOUT_MS,
      );
    } catch (err) {
      connection.destroy();
      throw err;
    }
    return new GuildPlayer(connection, options);
  }

  get channelId(): string | null {
    return this.connection.joinConfig.channelId;
  }

  /** Plays now if idle, otherwise enqueues. Returns the queue position (0 = playing now). */
  play(track: Track, announceIn: GuildTextBasedChannel | null): number {
    this.announceIn = announceIn ?? this.announceIn;
    if (this.current) {
      return this.queue.enqueue(track);
    }
    this.start(track);
    return 0;
  }

  /**
   * Queues several tracks (a playlist) and fetches their details in the
   * background. Returns the position of the first one (0 = playing now).
   */
  playMany(
    tracks: readonly Track[],
    announceIn: GuildTextBasedChannel | null,
  ): number {
    const [first, ...rest] = tracks;
    const position = this.play(first, announceIn);
    for (const track of rest) this.queue.enqueue(track);
    this.hydration = this.hydration
      .then(() => this.hydrate(tracks))
      .catch((err: Error) =>
        this.logger.error(`Fetching track details failed: ${err.message}`),
      );
    return position;
  }

  skip(): Track | null {
    const skipped = this.current;
    if (skipped) this.player.stop(true);
    return skipped;
  }

  pause(): boolean {
    return this.player.pause();
  }

  resume(): boolean {
    return this.player.unpause();
  }

  get isPaused(): boolean {
    const { status } = this.player.state;
    return (
      status === AudioPlayerStatus.Paused ||
      status === AudioPlayerStatus.AutoPaused
    );
  }

  /** Removes the last added track, or the one at `position` (1-based). */
  remove(position?: number): Track | undefined {
    return position === undefined
      ? this.queue.removeLast()
      : this.queue.removeAt(position);
  }

  /** Empties the upcoming tracks; the current one keeps playing. Returns how many were removed. */
  clearQueue(): number {
    const removed = this.queue.size;
    this.queue.clear();
    return removed;
  }

  snapshot(): QueueSnapshot {
    return {
      current: this.current,
      paused: this.isPaused,
      upcoming: this.queue.list(),
    };
  }

  get queueSize(): number {
    return this.queue.size;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearIdleTimer();
    this.queue.clear();
    this.current = null;
    this.player.stop(true);
    this.killAudio();
    if (this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }
    this.options.onDestroy();
  }

  private start(track: Track): void {
    this.clearIdleTimer();
    this.killAudio();
    this.current = track;
    this.audio = this.options.youtube.createStream(track);
    this.player.play(
      createAudioResource(this.audio.stream, {
        inputType: this.audio.type,
        metadata: track,
      }),
    );
  }

  private onTrackEnd(): void {
    if (this.destroyed) return;
    this.killAudio();
    this.current = null;

    const next = this.queue.dequeue();
    if (next) {
      this.start(next);
      this.announce(`▶️ Tocando agora: **${escapeMarkdown(next.title)}**`);
    } else {
      this.idleTimer = setTimeout(
        () => this.leaveForInactivity(),
        this.options.idleTimeoutMs,
      );
    }
  }

  /**
   * Swaps each still-queued track for its full details, one at a time to keep
   * the load low. Unavailable videos leave the queue with a notice; other
   * failures keep the track, which still plays through the transcoding path.
   */
  private async hydrate(tracks: readonly Track[]): Promise<void> {
    for (const track of tracks) {
      if (this.destroyed) return;
      // Already playing, played or removed by someone.
      if (!this.queue.includes(track)) continue;
      try {
        const details = await this.options.youtube.resolve(
          track.url,
          track.requestedBy,
        );
        this.queue.replace(track, details);
      } catch (err) {
        if (err instanceof VideoUnavailableError) {
          if (this.queue.delete(track)) {
            this.announce(
              `⏭️ Pulei **${escapeMarkdown(track.title)}**: ${err.reason}`,
            );
          }
        } else {
          this.logger.warn(
            `Could not fetch details for ${track.url}: ${(err as Error).message}`,
          );
        }
      }
    }
  }

  private leaveForInactivity(): void {
    const minutes = Math.round(this.options.idleTimeoutMs / 60_000);
    this.announce(
      `👋 Saí do canal de voz por inatividade (${minutes} min sem música).`,
    );
    this.destroy();
  }

  private killAudio(): void {
    this.audio?.kill();
    this.audio = null;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private announce(content: string): void {
    this.announceIn
      ?.send({ content, allowedMentions: { parse: [] } })
      .catch((err: Error) =>
        this.logger.warn(`Announce failed: ${err.message}`),
      );
  }
}
