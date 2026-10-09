import { Injectable, Logger } from '@nestjs/common';
import {
  type ChatInputCommandInteraction,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
} from 'discord.js';
import {
  Context,
  Options,
  SlashCommand,
  type SlashCommandContext,
} from 'necord';
import { PlayDto } from './dto/play.dto.js';
import { RemoveDto } from './dto/remove.dto.js';
import { trackLabel } from './format.js';
import { MusicError } from './music.errors.js';
import { MusicService } from './music.service.js';
import { playReply } from './play-reply.js';

const GUILD_ONLY = [InteractionContextType.Guild];
const QUEUE_PAGE_SIZE = 20;

@Injectable()
export class MusicCommands {
  private readonly logger = new Logger(MusicCommands.name);

  constructor(private readonly music: MusicService) {}

  @SlashCommand({
    name: 'play',
    description: 'Toca um vídeo ou playlist do YouTube, ou adiciona à fila',
    contexts: GUILD_ONLY,
  })
  async onPlay(
    @Context() [interaction]: SlashCommandContext,
    @Options() { url }: PlayDto,
  ) {
    if (!interaction.inCachedGuild()) return;

    let request;
    try {
      request = this.music.preparePlay(interaction.member, url);
    } catch (err) {
      return this.replyError(interaction, err);
    }

    await interaction.deferReply();
    try {
      const result = await this.music.play(
        request,
        interaction.member,
        interaction.channel,
      );
      await interaction.editReply(playReply(result));
    } catch (err) {
      await interaction.editReply(`❌ ${this.errorMessage(err)}`);
    }
  }

  @SlashCommand({
    name: 'pause',
    description: 'Pausa a música atual',
    contexts: GUILD_ONLY,
  })
  async onPause(@Context() [interaction]: SlashCommandContext) {
    if (!interaction.inCachedGuild()) return;
    await this.run(interaction, () => {
      this.music.pause(interaction.member);
      return '⏸️ Música pausada.';
    });
  }

  @SlashCommand({
    name: 'resume',
    description: 'Retoma a música pausada',
    contexts: GUILD_ONLY,
  })
  async onResume(@Context() [interaction]: SlashCommandContext) {
    if (!interaction.inCachedGuild()) return;
    await this.run(interaction, () => {
      this.music.resume(interaction.member);
      return '▶️ Música retomada.';
    });
  }

  @SlashCommand({
    name: 'skip',
    description: 'Pula a música atual',
    contexts: GUILD_ONLY,
  })
  async onSkip(@Context() [interaction]: SlashCommandContext) {
    if (!interaction.inCachedGuild()) return;
    await this.run(interaction, () => {
      const skipped = this.music.skip(interaction.member);
      return `⏭️ Pulei ${trackLabel(skipped)}.`;
    });
  }

  @SlashCommand({
    name: 'remove',
    description:
      'Remove uma música da fila (a última adicionada, ou a da posição informada)',
    contexts: GUILD_ONLY,
  })
  async onRemove(
    @Context() [interaction]: SlashCommandContext,
    @Options() { posicao }: RemoveDto,
  ) {
    if (!interaction.inCachedGuild()) return;
    await this.run(interaction, () => {
      const removed = this.music.remove(
        interaction.member,
        posicao ?? undefined,
      );
      return `🗑️ Removi ${trackLabel(removed)} da fila.`;
    });
  }

  @SlashCommand({
    name: 'stop',
    description: 'Para de tocar, limpa a fila e sai do canal de voz',
    contexts: GUILD_ONLY,
  })
  async onStop(@Context() [interaction]: SlashCommandContext) {
    if (!interaction.inCachedGuild()) return;
    await this.run(interaction, () => {
      this.music.stop(interaction.member);
      return '⏹️ Parei a música e saí do canal de voz.';
    });
  }

  @SlashCommand({
    name: 'clear',
    description: 'Limpa a fila (a música atual continua tocando)',
    contexts: GUILD_ONLY,
  })
  async onClear(@Context() [interaction]: SlashCommandContext) {
    if (!interaction.inCachedGuild()) return;
    await this.run(interaction, () => {
      const removed = this.music.clear(interaction.member);
      return `🧹 Limpei a fila (${removed} música(s) removida(s)).`;
    });
  }

  @SlashCommand({
    name: 'queue',
    description: 'Mostra a música atual e a fila',
    contexts: GUILD_ONLY,
  })
  async onQueue(@Context() [interaction]: SlashCommandContext) {
    if (!interaction.inCachedGuild()) return;
    const { current, paused, upcoming } = this.music.queue(interaction.guildId);
    if (!current && upcoming.length === 0) {
      return interaction.reply({
        content: 'A fila está vazia.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const lines = upcoming
      .slice(0, QUEUE_PAGE_SIZE)
      .map((track, i) => `**${i + 1}.** ${trackLabel(track)}`);
    if (upcoming.length > QUEUE_PAGE_SIZE) {
      lines.push(`…e mais ${upcoming.length - QUEUE_PAGE_SIZE} música(s).`);
    }

    const embed = new EmbedBuilder()
      .setTitle('Fila')
      .addFields({
        name: paused ? '⏸️ Pausada' : '▶️ Tocando agora',
        value: current ? trackLabel(current) : '—',
      })
      .addFields({
        name: `Próximas (${upcoming.length})`,
        value: lines.join('\n') || 'Nenhuma.',
      });
    return interaction.reply({ embeds: [embed] });
  }

  private async run(
    interaction: ChatInputCommandInteraction,
    action: () => string,
  ): Promise<void> {
    let content: string;
    try {
      content = action();
    } catch (err) {
      return this.replyError(interaction, err);
    }
    await interaction.reply({ content, allowedMentions: { parse: [] } });
  }

  private async replyError(
    interaction: ChatInputCommandInteraction,
    err: unknown,
  ): Promise<void> {
    await interaction.reply({
      content: `❌ ${this.errorMessage(err)}`,
      flags: MessageFlags.Ephemeral,
    });
  }

  private errorMessage(err: unknown): string {
    if (err instanceof MusicError) return err.message;
    this.logger.error(err instanceof Error ? (err.stack ?? err.message) : err);
    return 'Algo deu errado. Tente novamente.';
  }
}
