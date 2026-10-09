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
import { MusicError, VideoUnavailableError } from './music.errors.js';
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
  let resolve: Mock<(url: string, requestedBy: string) => Promise<Track>>;
  let player: GuildPlayer;

  beforeEach(async () => {
    vi.useFakeTimers();
    audioPlayer = new FakeAudioPlayer();
    connection = new FakeConnection();
    vi.mocked(createAudioPlayer).mockReturnValue(audioPlayer as never);
    vi.mocked(joinVoiceChannel).mockReturnValue(connection as never);
    textChannel = { send: vi.fn().mockResolvedValue(undefined) };
    onDestroy = vi.fn<() => void>();

    resolve = vi.fn(async (url: string) => ({
      ...track('x'),
      url,
      title: `full ${url.slice(-1)}`,
      hasOpusAudio: true,
    }));
    const youtube = {
      resolve,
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

  it('clearQueue empties the upcoming tracks but keeps the current one', () => {
    player.play(track('a'), textChannel as unknown as GuildTextBasedChannel);
    player.play(track('b'), textChannel as unknown as GuildTextBasedChannel);
    player.play(track('c'), textChannel as unknown as GuildTextBasedChannel);

    expect(player.clearQueue()).toBe(2);
    expect(player.snapshot().current?.title).toBe('a');
    expect(player.snapshot().upcoming).toEqual([]);
    expect(audioPlayer.stop).not.toHaveBeenCalled();
  });

  it('destroy stops playback, empties the queue and leaves the channel', () => {
    player.play(track('a'), textChannel as unknown as GuildTextBasedChannel);
    player.play(track('b'), textChannel as unknown as GuildTextBasedChannel);

    player.destroy();

    expect(audioPlayer.stop).toHaveBeenCalledWith(true);
    expect(player.snapshot()).toMatchObject({ current: null, upcoming: [] });
    expect(connection.destroy).toHaveBeenCalled();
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

  describe('playlists', () => {
    const text = () => textChannel as unknown as GuildTextBasedChannel;
    const flatTrack = (id: string): Track => ({
      ...track(id),
      url: `https://www.youtube.com/watch?v=${id}`,
      hasOpusAudio: false,
    });
    const flush = async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    };
    const upcomingTitles = () => player.snapshot().upcoming.map((t) => t.title);

    it('starts the first track and enqueues the rest when idle', async () => {
      const position = player.playMany(
        [flatTrack('a'), flatTrack('b'), flatTrack('c')],
        text(),
      );
      await flush();

      expect(position).toBe(0);
      expect(player.snapshot().current?.url).toMatch(/a$/);
      expect(player.snapshot().upcoming).toHaveLength(2);
    });

    it('returns the queue position of the first track when busy', () => {
      player.play(track('playing'), text());
      player.play(track('queued'), text());

      expect(player.playMany([flatTrack('a'), flatTrack('b')], text())).toBe(2);
    });

    it('fetches the details of the queued tracks in the background', async () => {
      player.playMany([flatTrack('a'), flatTrack('b'), flatTrack('c')], text());
      await flush();

      // "a" is already playing, so only the queued ones are fetched, in order.
      expect(resolve.mock.calls.map(([url]) => url.slice(-1))).toEqual([
        'b',
        'c',
      ]);
      expect(upcomingTitles()).toEqual(['full b', 'full c']);
      expect(player.snapshot().upcoming.every((t) => t.hasOpusAudio)).toBe(
        true,
      );
    });

    it('fetches one track at a time', async () => {
      resolve.mockReturnValue(new Promise(() => undefined));
      player.playMany([flatTrack('a'), flatTrack('b'), flatTrack('c')], text());
      await flush();

      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it('skips and announces unavailable videos', async () => {
      resolve.mockImplementation(async (url) => {
        if (url.endsWith('b')) {
          throw new VideoUnavailableError('Private video');
        }
        return { ...flatTrack('x'), url, title: `full ${url.slice(-1)}` };
      });
      player.playMany([flatTrack('a'), flatTrack('b'), flatTrack('c')], text());
      await flush();

      expect(upcomingTitles()).toEqual(['full c']);
      expect(textChannel.send).toHaveBeenCalledWith(
        expect.objectContaining({
          content: expect.stringMatching(/Pulei.*b.*Private video/),
        }),
      );
    });

    it('keeps the track when fetching fails for another reason', async () => {
      resolve.mockRejectedValue(new MusicError('O YouTube demorou demais.'));
      player.playMany([flatTrack('a'), flatTrack('b')], text());
      await flush();

      expect(upcomingTitles()).toEqual(['b']);
      expect(textChannel.send).not.toHaveBeenCalled();
    });

    it('does not fetch tracks removed before their turn', async () => {
      player.playMany([flatTrack('a'), flatTrack('b'), flatTrack('c')], text());
      player.remove(2);
      await flush();

      expect(resolve.mock.calls.map(([url]) => url.slice(-1))).toEqual(['b']);
    });

    it('stops fetching when the queue is cleared mid-fetch', async () => {
      let finishFetch!: (track: Track) => void;
      resolve.mockReturnValueOnce(
        new Promise<Track>((done) => (finishFetch = done)),
      );
      player.playMany([flatTrack('a'), flatTrack('b'), flatTrack('c')], text());
      await flush();
      expect(resolve).toHaveBeenCalledTimes(1); // "b" is being fetched

      player.clearQueue();
      finishFetch({ ...flatTrack('b'), title: 'full b' });
      await flush();

      expect(resolve).toHaveBeenCalledTimes(1); // "c" was never fetched
      expect(player.snapshot().upcoming).toEqual([]); // "b" did not come back
    });

    it('stops fetching once destroyed', async () => {
      player.playMany([flatTrack('a'), flatTrack('b'), flatTrack('c')], text());
      player.destroy();
      await flush();

      expect(resolve).not.toHaveBeenCalled();
    });
  });
});
