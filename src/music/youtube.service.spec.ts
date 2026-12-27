import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { spawn } from 'node:child_process';
import { StreamType } from '@discordjs/voice';
import { MusicError, VideoUnavailableError } from './music.errors.js';
import type { Track } from './track.js';
import {
  PLAYLIST_LIMIT,
  STREAM_ATTEMPTS,
  STREAM_RETRY_DELAY_MS,
  YoutubeService,
} from './youtube.service.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

class FakeProcess extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);

  finish(code: number, stdout = '', stderr = ''): void {
    this.stdout.end(stdout);
    this.stderr.end(stderr);
    setImmediate(() => this.emit('close', code));
  }
}

const URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw';
const spawnMock = vi.mocked(spawn);

const track = (hasOpusAudio: boolean): Track => ({
  url: URL,
  title: 'Me at the zoo',
  durationSec: 19,
  requestedBy: 'Alice',
  hasOpusAudio,
});

const OPUS_FORMAT = { format_id: '251', acodec: 'opus', vcodec: 'none' };
const AAC_FORMAT = { format_id: '140', acodec: 'mp4a.40.2', vcodec: 'none' };
const VIDEO_OPUS_FORMAT = { format_id: '1', acodec: 'opus', vcodec: 'vp9' };

describe('YoutubeService', () => {
  let service: YoutubeService;

  beforeEach(() => {
    spawnMock.mockReset();
    service = new YoutubeService();
  });

  describe('resolve', () => {
    const resolveWith = (metadata: object) => {
      const proc = new FakeProcess();
      spawnMock.mockReturnValue(proc as never);
      const result = service.resolve(URL, 'Alice');
      proc.finish(0, JSON.stringify(metadata));
      return result;
    };

    it('builds a track from the yt-dlp metadata', async () => {
      await expect(
        resolveWith({
          title: 'Me at the zoo',
          duration: 19,
          webpage_url: URL,
          formats: [AAC_FORMAT, OPUS_FORMAT],
        }),
      ).resolves.toEqual(track(true));

      const [bin, args, options] = spawnMock.mock.calls[0];
      expect(bin).toBe('yt-dlp');
      expect(args).toEqual(
        expect.arrayContaining([
          '--dump-single-json',
          '--no-playlist',
          '--js-runtimes',
          'node',
        ]),
      );
      expect(args?.at(-1)).toBe(URL);
      expect((options as { shell?: unknown } | undefined)?.shell).toBeFalsy();
    });

    it.each([
      ['only non-Opus audio', [AAC_FORMAT]],
      ['Opus only muxed with video', [VIDEO_OPUS_FORMAT]],
      ['no formats', undefined],
    ])('marks the track as not Opus when there is %s', async (_, formats) => {
      await expect(
        resolveWith({ title: 'x', duration: 1, formats }),
      ).resolves.toMatchObject({ hasOpusAudio: false });
    });

    it('uses 0 as duration when yt-dlp reports none (live streams)', async () => {
      await expect(
        resolveWith({ title: 'Live', duration: null }),
      ).resolves.toMatchObject({ durationSec: 0, url: URL });
    });

    it('rejects with the yt-dlp reason when the video is unavailable', async () => {
      const proc = new FakeProcess();
      spawnMock.mockReturnValue(proc as never);

      const result = service.resolve(URL, 'Alice');
      proc.finish(
        1,
        'null',
        'ERROR: [youtube] jNQXAC9IVRw: This video is unavailable\n',
      );

      await expect(result).rejects.toThrow(MusicError);
      await expect(result).rejects.toThrow('This video is unavailable');
      await expect(result).rejects.toBeInstanceOf(VideoUnavailableError);
      await expect(result).rejects.toMatchObject({
        reason: 'This video is unavailable',
      });
    });

    it('rejects when yt-dlp cannot be started', async () => {
      const proc = new FakeProcess();
      spawnMock.mockReturnValue(proc as never);

      const result = service.resolve(URL, 'Alice');
      proc.emit('error', new Error('spawn yt-dlp ENOENT'));

      await expect(result).rejects.toThrow('spawn yt-dlp ENOENT');
      await expect(result).rejects.not.toBeInstanceOf(VideoUnavailableError);
    });
  });

  describe('resolvePlaylist', () => {
    const PLAYLIST_URL =
      'https://www.youtube.com/playlist?list=UUuAXFkgsw1L7xaCfnd5JJOw';

    const resolveWith = (code: number, stdout: string, stderr = '') => {
      const proc = new FakeProcess();
      spawnMock.mockReturnValue(proc as never);
      const result = service.resolvePlaylist(PLAYLIST_URL, 'Alice');
      proc.finish(code, stdout, stderr);
      return result;
    };

    it('lists the first entries without fetching each video', async () => {
      const playlist = await resolveWith(
        0,
        JSON.stringify({
          title: 'Uploads from Rick Astley',
          playlist_count: 438,
          entries: [
            { id: 'E_MGy41IYVw', title: 'First', duration: 33 },
            { id: 'ihRdK3x3cUY', title: 'Second', duration: null },
          ],
        }),
      );

      expect(playlist).toEqual({
        title: 'Uploads from Rick Astley',
        totalCount: 438,
        tracks: [
          {
            url: 'https://www.youtube.com/watch?v=E_MGy41IYVw',
            title: 'First',
            durationSec: 33,
            requestedBy: 'Alice',
            hasOpusAudio: false,
          },
          {
            url: 'https://www.youtube.com/watch?v=ihRdK3x3cUY',
            title: 'Second',
            durationSec: 0,
            requestedBy: 'Alice',
            hasOpusAudio: false,
          },
        ],
      });

      const args = spawnMock.mock.calls[0][1];
      expect(args).toEqual(
        expect.arrayContaining([
          '--flat-playlist',
          '--dump-single-json',
          '--playlist-end',
          String(PLAYLIST_LIMIT),
        ]),
      );
      expect(args).not.toContain('--no-playlist');
      expect(args?.at(-1)).toBe(PLAYLIST_URL);
    });

    it('ignores entries without a video id', async () => {
      const playlist = await resolveWith(
        0,
        JSON.stringify({
          title: 'P',
          entries: [{ title: 'broken' }, { id: 'E_MGy41IYVw', title: 'ok' }],
        }),
      );

      expect(playlist.tracks.map((t) => t.title)).toEqual(['ok']);
      expect(playlist.totalCount).toBe(1);
    });

    it('rejects with the yt-dlp reason when the playlist cannot be loaded', async () => {
      const result = resolveWith(
        1,
        '',
        'ERROR: [youtube:tab] PLx: The playlist does not exist.\n',
      );

      await expect(result).rejects.toThrow(MusicError);
      await expect(result).rejects.toThrow('The playlist does not exist.');
    });
  });

  describe('createStream with Opus audio (passthrough)', () => {
    it('streams the WebM/Opus straight from yt-dlp, without ffmpeg', async () => {
      const ytdlp = new FakeProcess();
      spawnMock.mockReturnValueOnce(ytdlp as never);

      const audio = service.createStream(track(true));

      expect(spawnMock).toHaveBeenCalledTimes(1);
      expect(spawnMock.mock.calls[0][0]).toBe('yt-dlp');
      expect(spawnMock.mock.calls[0][1]).toEqual(
        expect.arrayContaining(['-f', 'bestaudio[acodec=opus]', '-o', '-']),
      );
      ytdlp.finish(0, 'webm');
      expect(await text(audio.stream)).toBe('webm');
      expect(audio.type).toBe(StreamType.WebmOpus);
    });

    it('fails the output stream when yt-dlp exits with an error', async () => {
      const ytdlp = new FakeProcess();
      spawnMock.mockReturnValueOnce(ytdlp as never);

      const audio = service.createStream(track(true));
      const failed = new Promise<Error>((resolve) =>
        audio.stream.once('error', resolve),
      );
      ytdlp.finish(1, '', 'ERROR: [youtube] x: Sign in to confirm your age\n');

      expect((await failed).message).toContain('Sign in to confirm your age');
    });

    it('kill terminates yt-dlp without failing the stream', async () => {
      const ytdlp = new FakeProcess();
      spawnMock.mockReturnValueOnce(ytdlp as never);

      const audio = service.createStream(track(true));
      const onError = vi.fn();
      audio.stream.on('error', onError);
      audio.kill();
      ytdlp.finish(null as never);
      await new Promise((resolve) => setImmediate(resolve));

      expect(ytdlp.kill).toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    });
  });

  describe('createStream without Opus audio (transcode)', () => {
    it('pipes yt-dlp into ffmpeg and exposes the Ogg/Opus output', async () => {
      const ytdlp = new FakeProcess();
      const ffmpeg = new FakeProcess();
      spawnMock
        .mockReturnValueOnce(ytdlp as never)
        .mockReturnValueOnce(ffmpeg as never);

      const audio = service.createStream(track(false));
      ytdlp.stdout.write('raw');
      const piped = await new Promise((resolve) =>
        ffmpeg.stdin.once('data', resolve),
      );

      expect(String(piped)).toBe('raw');
      ytdlp.finish(0);
      await once(ffmpeg.stdin, 'end');
      ffmpeg.finish(0, 'ogg');
      expect(await text(audio.stream)).toBe('ogg');
      expect(audio.type).toBe(StreamType.OggOpus);
      expect(spawnMock.mock.calls[0][0]).toBe('yt-dlp');
      expect(spawnMock.mock.calls[0][1]).toEqual(
        expect.arrayContaining(['-f', 'bestaudio/best']),
      );
      expect(spawnMock.mock.calls[1][0]).toBe('ffmpeg');
      expect(spawnMock.mock.calls[1][1]).toEqual(
        expect.arrayContaining(['-c:a', 'libopus', '-f', 'ogg']),
      );
    });

    it('fails the output stream when yt-dlp exits with an error', async () => {
      const ytdlp = new FakeProcess();
      const ffmpeg = new FakeProcess();
      spawnMock
        .mockReturnValueOnce(ytdlp as never)
        .mockReturnValueOnce(ffmpeg as never);

      const audio = service.createStream(track(false));
      const failed = new Promise<Error>((resolve) =>
        audio.stream.once('error', resolve),
      );
      ytdlp.finish(1, '', 'ERROR: [youtube] x: Sign in to confirm your age\n');

      expect((await failed).message).toContain('Sign in to confirm your age');
      expect(ffmpeg.kill).toHaveBeenCalled();
    });

    it('fails the output stream when ffmpeg exits with an error', async () => {
      const ytdlp = new FakeProcess();
      const ffmpeg = new FakeProcess();
      spawnMock
        .mockReturnValueOnce(ytdlp as never)
        .mockReturnValueOnce(ffmpeg as never);

      const audio = service.createStream(track(false));
      const failed = new Promise<Error>((resolve) =>
        audio.stream.once('error', resolve),
      );
      ffmpeg.stderr.end('Invalid data found when processing input\n');
      setImmediate(() => ffmpeg.emit('close', 1));

      expect((await failed).message).toContain('Invalid data found');
      expect(ytdlp.kill).toHaveBeenCalled();
    });

    it('kill terminates both processes without failing the stream', async () => {
      const ytdlp = new FakeProcess();
      const ffmpeg = new FakeProcess();
      spawnMock
        .mockReturnValueOnce(ytdlp as never)
        .mockReturnValueOnce(ffmpeg as never);

      const audio = service.createStream(track(false));
      const onError = vi.fn();
      audio.stream.on('error', onError);
      audio.kill();
      ytdlp.finish(null as never);
      await new Promise((resolve) => setImmediate(resolve));

      expect(ytdlp.kill).toHaveBeenCalled();
      expect(ffmpeg.kill).toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    });
  });

  describe('createStream when YouTube answers 403', () => {
    const FORBIDDEN =
      'ERROR: unable to download video data: HTTP Error 403: Forbidden\n';

    const spawnsInOrder = (count: number) => {
      const procs = Array.from({ length: count }, () => new FakeProcess());
      for (const proc of procs) spawnMock.mockReturnValueOnce(proc as never);
      return procs;
    };
    const refuse = async (proc: FakeProcess) => {
      proc.finish(1, '', FORBIDDEN);
      await once(proc, 'close');
    };
    const waitRetryDelay = () => vi.advanceTimersByTime(STREAM_RETRY_DELAY_MS);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('retries and plays the next attempt on the same stream', async () => {
      const [first, second] = spawnsInOrder(2);

      const audio = service.createStream(track(true));
      await refuse(first);
      expect(spawnMock).toHaveBeenCalledTimes(1);
      waitRetryDelay();
      expect(spawnMock).toHaveBeenCalledTimes(2);
      second.finish(0, 'webm');

      expect(await text(audio.stream)).toBe('webm');
    });

    it('restarts both yt-dlp and ffmpeg when transcoding', async () => {
      const [ytdlp1, ffmpeg1, ytdlp2, ffmpeg2] = spawnsInOrder(4);

      const audio = service.createStream(track(false));
      await refuse(ytdlp1);
      expect(ffmpeg1.kill).toHaveBeenCalled();
      ffmpeg1.finish(null as never);
      waitRetryDelay();
      ytdlp2.finish(0, 'raw');
      expect(await text(ffmpeg2.stdin)).toBe('raw');
      ffmpeg2.finish(0, 'ogg');

      expect(await text(audio.stream)).toBe('ogg');
    });

    it('gives up after the last attempt', async () => {
      const procs = spawnsInOrder(STREAM_ATTEMPTS);

      const audio = service.createStream(track(true));
      const onError = vi.fn();
      audio.stream.on('error', onError);
      for (const proc of procs) {
        expect(onError).not.toHaveBeenCalled();
        await refuse(proc);
        waitRetryDelay();
      }
      await new Promise((resolve) => setImmediate(resolve));

      expect(spawnMock).toHaveBeenCalledTimes(STREAM_ATTEMPTS);
      expect(onError).toHaveBeenCalledOnce();
      expect(onError.mock.calls[0][0].message).toContain('HTTP Error 403');
    });

    it('does not retry once audio came out', async () => {
      const [ytdlp] = spawnsInOrder(1);

      const audio = service.createStream(track(true));
      const failed = new Promise<Error>((resolve) =>
        audio.stream.once('error', resolve),
      );
      ytdlp.stdout.write('webm');
      await once(audio.stream, 'readable');
      await refuse(ytdlp);

      expect((await failed).message).toContain('HTTP Error 403');
      waitRetryDelay();
      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    it('does not retry other errors', async () => {
      const [ytdlp] = spawnsInOrder(1);

      const audio = service.createStream(track(true));
      const failed = new Promise((resolve) =>
        audio.stream.once('error', resolve),
      );
      ytdlp.finish(1, '', 'ERROR: [youtube] x: Private video\n');
      await failed;

      waitRetryDelay();
      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    it('kill cancels a pending retry', async () => {
      const [ytdlp] = spawnsInOrder(1);

      const audio = service.createStream(track(true));
      await refuse(ytdlp);
      audio.kill();
      waitRetryDelay();

      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    it('kill terminates the process of a later attempt', async () => {
      const [first, second] = spawnsInOrder(2);

      const audio = service.createStream(track(true));
      await refuse(first);
      waitRetryDelay();
      audio.kill();

      expect(second.kill).toHaveBeenCalled();
    });
  });
});
