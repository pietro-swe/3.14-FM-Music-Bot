import type { GuildMember, GuildTextBasedChannel } from 'discord.js';
import type { GuildPlayer } from './guild-player.js';
import type { GuildPlayerFactory } from './guild-player.factory.js';
import { MusicError } from './music.errors.js';
import { MusicService } from './music.service.js';
import type { Track } from './track.js';
import type { YoutubeService } from './youtube.service.js';

const GUILD = 'guild-1';
const VALID_URL = 'https://youtu.be/jNQXAC9IVRw';
const CANONICAL_URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const PLAYLIST_URL =
  'https://youtube.com/playlist?list=UUuAXFkgsw1L7xaCfnd5JJOw&si=x';
const CANONICAL_PLAYLIST_URL =
  'https://www.youtube.com/playlist?list=UUuAXFkgsw1L7xaCfnd5JJOw';

const member = (channelId: string | null, name = 'Alice') =>
  ({
    displayName: name,
    guild: { id: GUILD },
    voice: {
      channelId,
      channel: channelId ? { id: channelId, guild: { id: GUILD } } : null,
    },
  }) as unknown as GuildMember;

const track = (title: string): Track => ({
  url: CANONICAL_URL,
  title,
  durationSec: 19,
  requestedBy: 'Alice',
  hasOpusAudio: true,
});

function fakePlayer(channelId: string) {
  return {
    channelId,
    isPaused: false,
    play: vi.fn(() => 0),
    playMany: vi.fn(() => 0),
    skip: vi.fn<() => Track | null>(() => track('current')),
    pause: vi.fn(() => true),
    resume: vi.fn(() => true),
    remove: vi.fn<(p?: number) => Track | undefined>(() => track('removed')),
    clearQueue: vi.fn(() => 3),
    queueSize: 3,
    snapshot: vi.fn(() => ({ current: null, paused: false, upcoming: [] })),
    destroy: vi.fn(),
  };
}
type FakePlayer = ReturnType<typeof fakePlayer>;

describe('MusicService', () => {
  let service: MusicService;
  let youtube: {
    resolve: ReturnType<typeof vi.fn>;
    resolvePlaylist: ReturnType<typeof vi.fn>;
  };
  let factory: { connect: ReturnType<typeof vi.fn> };
  let player: FakePlayer;
  let onDestroy: () => void;
  const textChannel = {} as GuildTextBasedChannel;

  beforeEach(() => {
    youtube = {
      resolve: vi.fn(async (url: string) => ({ ...track('song'), url })),
      resolvePlaylist: vi.fn(async () => ({
        title: 'Mix',
        totalCount: 40,
        tracks: [track('one'), track('two')],
      })),
    };
    player = fakePlayer('voice-1');
    factory = {
      connect: vi.fn(async (_channel, destroyCb: () => void) => {
        onDestroy = destroyCb;
        return player as unknown as GuildPlayer;
      }),
    };
    service = new MusicService(
      factory as unknown as GuildPlayerFactory,
      youtube as unknown as YoutubeService,
    );
  });

  const play = async (m = member('voice-1'), url = VALID_URL) =>
    service.play(service.preparePlay(m, url), m, textChannel);

  describe('preparePlay', () => {
    it('accepts playlist URLs', () => {
      expect(
        service.preparePlay(member('voice-1'), PLAYLIST_URL),
      ).toMatchObject({ kind: 'playlist', url: CANONICAL_PLAYLIST_URL });
    });

    it('rejects URLs that are not YouTube videos', () => {
      expect(() =>
        service.preparePlay(member('voice-1'), 'https://vimeo.com/1'),
      ).toThrow(MusicError);
    });

    it('requires the user to be in a voice channel', () => {
      expect(() => service.preparePlay(member(null), VALID_URL)).toThrow(
        /canal de voz/,
      );
    });
  });

  describe('play', () => {
    it('resolves the canonical URL, connects and plays', async () => {
      const result = await play();

      expect(youtube.resolve).toHaveBeenCalledWith(CANONICAL_URL, 'Alice');
      expect(factory.connect).toHaveBeenCalledTimes(1);
      expect(player.play).toHaveBeenCalledWith(
        expect.objectContaining({ url: CANONICAL_URL }),
        textChannel,
      );
      expect(result).toMatchObject({ kind: 'video', position: 0 });
    });

    it('reuses the existing player of the guild', async () => {
      await play();
      player.play.mockReturnValue(1);
      const result = await play();

      expect(factory.connect).toHaveBeenCalledTimes(1);
      expect(result.position).toBe(1);
    });

    it('connects only once for concurrent plays', async () => {
      await Promise.all([play(), play()]);
      expect(factory.connect).toHaveBeenCalledTimes(1);
    });

    it('refuses to play when the bot is in another channel', async () => {
      await play();
      await expect(play(member('voice-2'))).rejects.toThrow(MusicError);
    });

    it('does not connect when the video cannot be resolved', async () => {
      youtube.resolve.mockRejectedValue(new MusicError('unavailable'));
      await expect(play()).rejects.toThrow('unavailable');
      expect(factory.connect).not.toHaveBeenCalled();
    });

    it('enqueues the playlist tracks', async () => {
      const result = await play(member('voice-1'), PLAYLIST_URL);

      expect(youtube.resolvePlaylist).toHaveBeenCalledWith(
        CANONICAL_PLAYLIST_URL,
        'Alice',
      );
      expect(youtube.resolve).not.toHaveBeenCalled();
      expect(player.playMany).toHaveBeenCalledWith(
        [
          expect.objectContaining({ title: 'one' }),
          expect.objectContaining({ title: 'two' }),
        ],
        textChannel,
      );
      expect(result).toEqual({
        kind: 'playlist',
        title: 'Mix',
        totalCount: 40,
        tracks: [
          expect.objectContaining({ title: 'one' }),
          expect.objectContaining({ title: 'two' }),
        ],
        position: 0,
      });
    });

    it('does not connect for an empty playlist', async () => {
      youtube.resolvePlaylist.mockResolvedValue({
        title: 'Empty',
        totalCount: 0,
        tracks: [],
      });

      await expect(play(member('voice-1'), PLAYLIST_URL)).rejects.toThrow(
        /playlist.*vazia/i,
      );
      expect(factory.connect).not.toHaveBeenCalled();
    });

    it('creates a new player after the previous one was destroyed', async () => {
      await play();
      onDestroy();
      await play();
      expect(factory.connect).toHaveBeenCalledTimes(2);
    });
  });

  describe('controls', () => {
    it('fail when nothing is playing in the guild', () => {
      expect(() => service.skip(member('voice-1'))).toThrow(
        /Não estou tocando/,
      );
    });

    it('fail when the user is not in the bot channel', async () => {
      await play();
      expect(() => service.skip(member('voice-2'))).toThrow(/mesmo canal/);
      expect(() => service.pause(member(null))).toThrow(/mesmo canal/);
      expect(player.skip).not.toHaveBeenCalled();
    });

    it('skip returns the skipped track', async () => {
      await play();
      expect(service.skip(member('voice-1')).title).toBe('current');
    });

    it('skip fails when there is no current track', async () => {
      await play();
      player.skip.mockReturnValue(null);
      expect(() => service.skip(member('voice-1'))).toThrow(MusicError);
    });

    it('pause fails when already paused', async () => {
      await play();
      player.isPaused = true;
      expect(() => service.pause(member('voice-1'))).toThrow(/já está pausada/);
      expect(player.pause).not.toHaveBeenCalled();
    });

    it('resume fails when not paused', async () => {
      await play();
      expect(() => service.resume(member('voice-1'))).toThrow(
        /não está pausada/,
      );
    });

    it('pause and resume delegate to the player', async () => {
      await play();
      service.pause(member('voice-1'));
      player.isPaused = true;
      service.resume(member('voice-1'));
      expect(player.pause).toHaveBeenCalled();
      expect(player.resume).toHaveBeenCalled();
    });

    it('remove without position removes the last added track', async () => {
      await play();
      service.remove(member('voice-1'));
      expect(player.remove).toHaveBeenCalledWith(undefined);
    });

    it('remove with a position delegates it', async () => {
      await play();
      service.remove(member('voice-1'), 2);
      expect(player.remove).toHaveBeenCalledWith(2);
    });

    it('remove fails on an invalid position', async () => {
      await play();
      player.remove.mockReturnValue(undefined);
      expect(() => service.remove(member('voice-1'), 9)).toThrow(/posição 9/i);
    });

    it('remove fails on an empty queue', async () => {
      await play();
      player.remove.mockReturnValue(undefined);
      player.queueSize = 0;
      expect(() => service.remove(member('voice-1'))).toThrow(
        /fila está vazia/,
      );
    });

    it('stop destroys the player of the guild', async () => {
      await play();
      service.stop(member('voice-1'));
      expect(player.destroy).toHaveBeenCalled();
    });

    it('stop requires being in the bot channel', async () => {
      await play();
      expect(() => service.stop(member('voice-2'))).toThrow(/mesmo canal/);
      expect(player.destroy).not.toHaveBeenCalled();
    });

    it('stop fails when nothing is playing in the guild', () => {
      expect(() => service.stop(member('voice-1'))).toThrow(
        /Não estou tocando/,
      );
    });

    it('clear empties the queue and returns how many tracks left', async () => {
      await play();
      expect(service.clear(member('voice-1'))).toBe(3);
      expect(player.clearQueue).toHaveBeenCalled();
    });

    it('clear fails when the queue is already empty', async () => {
      await play();
      player.queueSize = 0;
      expect(() => service.clear(member('voice-1'))).toThrow(/já está vazia/);
      expect(player.clearQueue).not.toHaveBeenCalled();
    });

    it('clear requires being in the bot channel', async () => {
      await play();
      expect(() => service.clear(member('voice-2'))).toThrow(/mesmo canal/);
      expect(player.clearQueue).not.toHaveBeenCalled();
    });
  });

  describe('queue', () => {
    it('returns an empty snapshot when nothing is playing', () => {
      expect(service.queue(GUILD)).toEqual({
        current: null,
        paused: false,
        upcoming: [],
      });
    });

    it('returns the player snapshot', async () => {
      await play();
      service.queue(GUILD);
      expect(player.snapshot).toHaveBeenCalled();
    });
  });

  it('destroys every player on shutdown', async () => {
    await play();
    service.onApplicationShutdown();
    expect(player.destroy).toHaveBeenCalled();
  });
});
