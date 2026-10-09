import { Injectable } from '@nestjs/common';
import type { VoiceBasedChannel } from 'discord.js';
import { GuildPlayer } from './guild-player.js';
import { YoutubeService } from './youtube.service.js';

const IDLE_TIMEOUT_MS = 5 * 60_000;

@Injectable()
export class GuildPlayerFactory {
  constructor(private readonly youtube: YoutubeService) {}

  connect(
    channel: VoiceBasedChannel,
    onDestroy: () => void,
  ): Promise<GuildPlayer> {
    return GuildPlayer.connect(channel, {
      youtube: this.youtube,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      onDestroy,
    });
  }
}
