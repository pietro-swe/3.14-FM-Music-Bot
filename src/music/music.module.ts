import { Module } from '@nestjs/common';
import { GuildPlayerFactory } from './guild-player.factory.js';
import { MusicCommands } from './music.commands.js';
import { MusicService } from './music.service.js';
import { YoutubeService } from './youtube.service.js';

@Module({
  providers: [YoutubeService, GuildPlayerFactory, MusicService, MusicCommands],
})
export class MusicModule {}
