import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { IntentsBitField } from 'discord.js';
import { NecordModule } from 'necord';
import { AppUpdate } from './app.update.js';
import { MusicModule } from './music/music.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    NecordModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const devGuild = config.get<string>('DISCORD_DEV_GUILD_ID');
        return {
          token: config.getOrThrow<string>('DISCORD_TOKEN'),
          intents: [
            IntentsBitField.Flags.Guilds,
            IntentsBitField.Flags.GuildVoiceStates,
          ],
          development: devGuild ? [devGuild] : false,
        };
      },
    }),
    MusicModule,
  ],
  providers: [AppUpdate],
})
export class AppModule {}
