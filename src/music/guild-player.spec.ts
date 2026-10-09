import { EventEmitter } from 'node:events';
import {
  AudioPlayerStatus,
  createAudioPlayer,
  joinVoiceChannel,
  StreamType,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import type { GuildTextBasedChannel, VoiceBasedChannel } from 'discord.js';
import type { Mock } from 'vitest';
import { GuildPlayer } from './guild-player.js';
import type { Track } from './track.js';
import type { YoutubeService } from './youtube.service.js';

vi.mock('@discordjs/voice', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@discordjs/voice')>()),
  createAudioPlayer: vi.fn(),
  createAudioResource: vi.fn(() => ({})),
  entersState: vi.fn(async (target: unknown) => target),
  joinVoiceChannel: vi.fn(),
}));

const IDLE_TIMEOUT_MS = 5 * 60_000;

class FakeAudioPlayer extends EventEmitter {
  state = { status: AudioPlayerStatus.Idle };
  play = vi.fn();
  stop = vi.fn(() => true);
  pause = vi.fn(() => true);
  unpause = vi.fn(() => true);
}

class FakeConnection extends EventEmitter {
  joinConfig = { guildId: 'guild-1', channelId: 'voice-1' };
  state = { status: VoiceConnectionStatus.Ready };
  subscribe = vi.fn();
  destroy = vi.fn(() => {
    this.state = { status: VoiceConnectionStatus.Destroyed };
  });
}

const track = (title: string): Track => ({
  url: `https://www.youtube.com/watch?v=${title}`,
  title,
  durationSec: 60,
  requestedBy: 'Alice',
  hasOpusAudio: true,
});

describe('GuildPlayer', () => {
  let audioPlayer: FakeAudioPlayer;
  let connection: FakeConnection;
  let textChannel: { send: ReturnType<typeof vi.fn> };
  let onDestroy: Mock<() => void>;
  let player: GuildPlayer;

  beforeEach(async () => {
    vi.useFakeTimers();
    audioPlayer = new FakeAudioPlayer();
    connection = new FakeConnection();
    vi.mocked(createAudioPlayer).mockReturnValue(audioPlayer as never);
    vi.mocked(joinVoiceChannel).mockReturnValue(connection as never);
    textChannel = { send: vi.fn().mockResolvedValue(undefined) };
    onDestroy = vi.fn<() => void>();

    const youtube = {
      createStream: vi.fn(() => ({
        stream: {},
        type: StreamType.WebmOpus,
        kill: vi.fn(),
      })),
    } as unknown as YoutubeService;
    const channel = {
      id: 'voice-1',
      guild: { id: 'guild-1', voiceAdapterCreator: vi.fn() },
    } as unknown as VoiceBasedChannel;

    player = await GuildPlayer.connect(channel, {
      youtube,
      idleTimeoutMs: IDLE_TIMEOUT_MS,
      onDestroy,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const playAndFinish = (title: string) => {
    player.play(track(title), textChannel as unknown as GuildTextBasedChannel);
    audioPlayer.emit(AudioPlayerStatus.Idle);
  };

  it('announces and leaves after the idle timeout when the queue ends', () => {
    playAndFinish('a');

    vi.advanceTimersByTime(IDLE_TIMEOUT_MS - 1);
    expect(connection.destroy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(textChannel.send).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('inatividade'),
      }),
    );
    expect(connection.destroy).toHaveBeenCalled();
    expect(onDestroy).toHaveBeenCalled();
  });

  it('cancels the idle timeout when a new track starts', () => {
    playAndFinish('a');
    vi.advanceTimersByTime(IDLE_TIMEOUT_MS - 1);
    player.play(track('b'), textChannel as unknown as GuildTextBasedChannel);

    vi.advanceTimersByTime(IDLE_TIMEOUT_MS);
    expect(textChannel.send).not.toHaveBeenCalled();
    expect(connection.destroy).not.toHaveBeenCalled();
  });

  it('does not announce inactivity when destroyed for another reason', () => {
    playAndFinish('a');
    player.destroy();

    vi.advanceTimersByTime(IDLE_TIMEOUT_MS);
    expect(textChannel.send).not.toHaveBeenCalled();
    expect(onDestroy).toHaveBeenCalledTimes(1);
  });

  it('plays the next queued track when the current one ends', () => {
    player.play(track('a'), textChannel as unknown as GuildTextBasedChannel);
    player.play(track('b'), textChannel as unknown as GuildTextBasedChannel);
    audioPlayer.emit(AudioPlayerStatus.Idle);

    expect(audioPlayer.play).toHaveBeenCalledTimes(2);
    expect(player.snapshot().current?.title).toBe('b');
    expect(textChannel.send).toHaveBeenCalledWith(
      expect.objectContaining({ content: expect.stringContaining('b') }),
    );
  });
});
