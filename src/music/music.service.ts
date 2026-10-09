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
import { parseYoutubeUrl } from './youtube-url.js';

export interface PlayRequest {
  url: string;
  channel: VoiceBasedChannel;
}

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
    const url = parseYoutubeUrl(rawUrl);
    if (!url) {
      throw new MusicError('Isso não parece um link de vídeo do YouTube.');
    }
    const channel = member.voice.channel;
    if (!channel) {
      throw new MusicError('Entre em um canal de voz para tocar música.');
    }
    this.assertSameChannel(this.players.get(member.guild.id), channel.id);
    return { url, channel };
  }

  /** Returns the track and its queue position (0 = playing now). */
  async play(
    request: PlayRequest,
    member: GuildMember,
    announceIn: GuildTextBasedChannel | null,
  ): Promise<{ track: Track; position: number }> {
    const track = await this.youtube.resolve(request.url, member.displayName);
    const player = await this.getOrConnect(request.channel);
    this.assertSameChannel(player, request.channel.id);
    return { track, position: player.play(track, announceIn) };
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

  queue(guildId: string): QueueSnapshot {
    return this.players.get(guildId)?.snapshot() ?? EMPTY_QUEUE;
  }

  onApplicationShutdown(): void {
    for (const player of this.players.values()) player.destroy();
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
