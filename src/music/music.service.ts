import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type {
  GuildMember,
  GuildTextBasedChannel,
  VoiceBasedChannel,
} from 'discord.js';
import type { GuildPlayer, QueueSnapshot } from './guild-player.js';
import { GuildPlayerFactory } from './guild-player.factory.js';
import { MusicError } from './music.errors.js';
import type { Track } from './track.js';
import { YoutubeService } from './youtube.service.js';
import { parseYoutubeUrl, type YoutubeLink } from './youtube-url.js';

export type PlayRequest = YoutubeLink & { channel: VoiceBasedChannel };

/** `position` is where the (first) track landed in the queue; 0 = playing now. */
export type PlayResult =
  | { kind: 'video'; track: Track; position: number }
  | {
      kind: 'playlist';
      title: string;
      totalCount: number;
      tracks: Track[];
      position: number;
    };

const EMPTY_QUEUE: QueueSnapshot = {
  current: null,
  paused: false,
  upcoming: [],
};

@Injectable()
export class MusicService implements OnApplicationShutdown {
  private readonly players = new Map<string, GuildPlayer>();
  private readonly connecting = new Map<string, Promise<GuildPlayer>>();

  constructor(
    private readonly playerFactory: GuildPlayerFactory,
    private readonly youtube: YoutubeService,
  ) {}

  /** Fast, synchronous checks done before the slow part of `/play`. */
  preparePlay(member: GuildMember, rawUrl: string): PlayRequest {
    const link = parseYoutubeUrl(rawUrl);
    if (!link) {
      throw new MusicError(
        'Isso não parece um link de vídeo ou playlist do YouTube.',
      );
    }
    const channel = member.voice.channel;
    if (!channel) {
      throw new MusicError('Entre em um canal de voz para tocar música.');
    }
    this.assertSameChannel(this.players.get(member.guild.id), channel.id);
    return { ...link, channel };
  }

  async play(
    request: PlayRequest,
    member: GuildMember,
    announceIn: GuildTextBasedChannel | null,
  ): Promise<PlayResult> {
    if (request.kind === 'playlist') {
      return this.playPlaylist(request, member, announceIn);
    }
    const track = await this.youtube.resolve(request.url, member.displayName);
    const player = await this.connectedPlayer(request.channel);
    return { kind: 'video', track, position: player.play(track, announceIn) };
  }

  skip(member: GuildMember): Track {
    const skipped = this.controlledPlayer(member).skip();
    if (!skipped) throw new MusicError('Não há nenhuma música tocando.');
    return skipped;
  }

  pause(member: GuildMember): void {
    const player = this.controlledPlayer(member);
    if (player.isPaused) throw new MusicError('A música já está pausada.');
    if (!player.pause()) {
      throw new MusicError('Não há nenhuma música tocando agora.');
    }
  }

  resume(member: GuildMember): void {
    const player = this.controlledPlayer(member);
    if (!player.isPaused || !player.resume()) {
      throw new MusicError('A música não está pausada.');
    }
  }

  /** Removes the last added track, or the one at `position` (1-based). */
  remove(member: GuildMember, position?: number): Track {
    const player = this.controlledPlayer(member);
    const removed = player.remove(position);
    if (removed) return removed;
    if (player.queueSize === 0) {
      throw new MusicError('A fila está vazia.');
    }
    throw new MusicError(
      `A posição ${position} não existe. A fila tem ${player.queueSize} música(s).`,
    );
  }

  /** Stops playing, drops the queue and leaves the voice channel. */
  stop(member: GuildMember): void {
    this.controlledPlayer(member).destroy();
  }

  /** Empties the upcoming tracks and returns how many were removed. */
  clear(member: GuildMember): number {
    const player = this.controlledPlayer(member);
    if (player.queueSize === 0) {
      throw new MusicError('A fila já está vazia.');
    }
    return player.clearQueue();
  }

  queue(guildId: string): QueueSnapshot {
    return this.players.get(guildId)?.snapshot() ?? EMPTY_QUEUE;
  }

  onApplicationShutdown(): void {
    for (const player of this.players.values()) player.destroy();
  }

  private async playPlaylist(
    request: PlayRequest,
    member: GuildMember,
    announceIn: GuildTextBasedChannel | null,
  ): Promise<PlayResult> {
    const playlist = await this.youtube.resolvePlaylist(
      request.url,
      member.displayName,
    );
    if (playlist.tracks.length === 0) {
      throw new MusicError('Essa playlist está vazia ou é privada.');
    }
    const player = await this.connectedPlayer(request.channel);
    return {
      kind: 'playlist',
      ...playlist,
      position: player.playMany(playlist.tracks, announceIn),
    };
  }

  private async connectedPlayer(
    channel: VoiceBasedChannel,
  ): Promise<GuildPlayer> {
    const player = await this.getOrConnect(channel);
    this.assertSameChannel(player, channel.id);
    return player;
  }

  private controlledPlayer(member: GuildMember): GuildPlayer {
    const player = this.players.get(member.guild.id);
    if (!player) throw new MusicError('Não estou tocando nada neste servidor.');
    if (member.voice.channelId !== player.channelId) {
      throw new MusicError(
        'Você precisa estar no mesmo canal de voz que eu para fazer isso.',
      );
    }
    return player;
  }

  private assertSameChannel(
    player: GuildPlayer | undefined,
    channelId: string,
  ) {
    if (player && player.channelId !== channelId) {
      throw new MusicError(
        `Já estou tocando em <#${player.channelId}>. Entre lá para adicionar músicas.`,
      );
    }
  }

  private getOrConnect(channel: VoiceBasedChannel): Promise<GuildPlayer> {
    const guildId = channel.guild.id;
    const existing = this.players.get(guildId);
    if (existing) return Promise.resolve(existing);

    let pending = this.connecting.get(guildId);
    if (!pending) {
      let created: GuildPlayer | undefined;
      pending = this.playerFactory
        .connect(channel, () => {
          if (this.players.get(guildId) === created)
            this.players.delete(guildId);
        })
        .then((player) => {
          created = player;
          this.players.set(guildId, player);
          return player;
        })
        .finally(() => this.connecting.delete(guildId));
      this.connecting.set(guildId, pending);
    }
    return pending;
  }
}
