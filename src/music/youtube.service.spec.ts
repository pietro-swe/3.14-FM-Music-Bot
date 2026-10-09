import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { MusicError } from './music.errors.js';
import { YoutubeService } from './youtube.service.js';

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

describe('YoutubeService', () => {
  let service: YoutubeService;

  beforeEach(() => {
    spawnMock.mockReset();
    service = new YoutubeService();
  });

  describe('resolve', () => {
    it('builds a track from the yt-dlp metadata', async () => {
      const proc = new FakeProcess();
      spawnMock.mockReturnValue(proc as never);

      const result = service.resolve(URL, 'Alice');
      proc.finish(
        0,
        JSON.stringify({
          title: 'Me at the zoo',
          duration: 19,
          webpage_url: URL,
        }),
      );

      await expect(result).resolves.toEqual({
        url: URL,
        title: 'Me at the zoo',
        durationSec: 19,
        requestedBy: 'Alice',
      });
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

    it('uses 0 as duration when yt-dlp reports none (live streams)', async () => {
      const proc = new FakeProcess();
      spawnMock.mockReturnValue(proc as never);

      const result = service.resolve(URL, 'Alice');
      proc.finish(0, JSON.stringify({ title: 'Live', duration: null }));

      await expect(result).resolves.toMatchObject({ durationSec: 0, url: URL });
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
    });

    it('rejects when yt-dlp cannot be started', async () => {
      const proc = new FakeProcess();
      spawnMock.mockReturnValue(proc as never);

      const result = service.resolve(URL, 'Alice');
      proc.emit('error', new Error('spawn yt-dlp ENOENT'));

      await expect(result).rejects.toThrow('spawn yt-dlp ENOENT');
    });
  });

  describe('createStream', () => {
    it('pipes yt-dlp into ffmpeg and exposes the ffmpeg output', async () => {
      const ytdlp = new FakeProcess();
      const ffmpeg = new FakeProcess();
      spawnMock
        .mockReturnValueOnce(ytdlp as never)
        .mockReturnValueOnce(ffmpeg as never);

      const audio = service.createStream(URL);
      ytdlp.stdout.write('raw');
      const piped = await new Promise((resolve) =>
        ffmpeg.stdin.once('data', resolve),
      );

      expect(String(piped)).toBe('raw');
      expect(audio.stream).toBe(ffmpeg.stdout);
      expect(spawnMock.mock.calls[0][0]).toBe('yt-dlp');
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

      const audio = service.createStream(URL);
      const failed = new Promise<Error>((resolve) =>
        audio.stream.once('error', resolve),
      );
      ytdlp.finish(1, '', 'ERROR: [youtube] x: Sign in to confirm your age\n');

      expect((await failed).message).toContain('Sign in to confirm your age');
    });

    it('kill terminates both processes without failing the stream', async () => {
      const ytdlp = new FakeProcess();
      const ffmpeg = new FakeProcess();
      spawnMock
        .mockReturnValueOnce(ytdlp as never)
        .mockReturnValueOnce(ffmpeg as never);

      const audio = service.createStream(URL);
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
});
