import { type ChildProcessByStdio, spawn } from 'node:child_process';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { StreamType } from '@discordjs/voice';
import { Injectable, Logger } from '@nestjs/common';
import { MusicError, VideoUnavailableError } from './music.errors.js';
import type { Track } from './track.js';

const YTDLP_COMMON_ARGS = ['--no-warnings', '--quiet', '--js-runtimes', 'node'];
const RESOLVE_TIMEOUT_MS = 30_000;
/** Total tries for a download that YouTube refuses with a 403. */
export const STREAM_ATTEMPTS = 3;
export const STREAM_RETRY_DELAY_MS = 500;
/** Only the first tracks of a playlist are queued. */
export const PLAYLIST_LIMIT = 30;

type PipedProcess = ChildProcessByStdio<Writable | null, Readable, Readable>;

/** The processes behind one try at streaming a track. */
interface Pipeline {
  output: Readable;
  processes: {
    name: string;
    proc: PipedProcess;
    reason: (stderr: string) => string;
  }[];
}

export interface AudioStream {
  stream: Readable;
  type: StreamType.WebmOpus | StreamType.OggOpus;
  kill(): void;
}

export interface Playlist {
  title: string;
  /** Size of the whole playlist; `tracks` stops at `PLAYLIST_LIMIT`. */
  totalCount: number;
  tracks: Track[];
}

interface YtDlpMetadata {
  title?: string;
  duration?: number | null;
  webpage_url?: string;
  formats?: { acodec?: string; vcodec?: string }[];
}

interface YtDlpPlaylist {
  title?: string;
  playlist_count?: number;
  entries?: { id?: string; title?: string; duration?: number | null }[];
}

@Injectable()
export class YoutubeService {
  private readonly logger = new Logger(YoutubeService.name);

  /** Fetches the video metadata. `url` must already be validated. */
  async resolve(url: string, requestedBy: string): Promise<Track> {
    const meta = await this.runJson<YtDlpMetadata>(
      ['--dump-single-json', '--no-playlist', url],
      (reason) => new VideoUnavailableError(reason),
    );
    return {
      url: meta.webpage_url ?? url,
      title: meta.title ?? url,
      durationSec: meta.duration ?? 0,
      requestedBy,
      hasOpusAudio: (meta.formats ?? []).some(
        (f) => f.acodec === 'opus' && f.vcodec === 'none',
      ),
    };
  }

  /**
   * Lists the first `PLAYLIST_LIMIT` videos of a playlist without fetching each
   * one (`--flat-playlist`), so it is fast. The tracks only carry what the
   * listing has; `resolve` fills in the rest later.
   */
  async resolvePlaylist(url: string, requestedBy: string): Promise<Playlist> {
    const playlist = await this.runJson<YtDlpPlaylist>(
      [
        '--flat-playlist',
        '--dump-single-json',
        '--playlist-end',
        String(PLAYLIST_LIMIT),
        url,
      ],
      (reason) =>
        new MusicError(`Não consegui carregar essa playlist: ${reason}`),
    );
    const tracks = (playlist.entries ?? []).flatMap((entry) =>
      entry.id
        ? [
            {
              url: `https://www.youtube.com/watch?v=${entry.id}`,
              title: entry.title ?? entry.id,
              durationSec: entry.duration ?? 0,
              requestedBy,
              hasOpusAudio: false,
            },
          ]
        : [],
    );
    return {
      title: playlist.title ?? url,
      totalCount: playlist.playlist_count ?? tracks.length,
      tracks,
    };
  }

  /** Runs yt-dlp and parses its JSON output. `args` must end with the URL. */
  private runJson<T>(
    args: string[],
    onFailure: (reason: string) => Error,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const proc = spawn('yt-dlp', [...YTDLP_COMMON_ARGS, ...args]);
      const stdout = collect(proc.stdout);
      const stderr = collect(proc.stderr);

      const timeout = setTimeout(() => {
        proc.kill('SIGKILL');
        reject(new MusicError('O YouTube demorou demais para responder.'));
      }, RESOLVE_TIMEOUT_MS);

      proc.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
      proc.on('close', (code) => {
        clearTimeout(timeout);
        if (code !== 0) {
          reject(onFailure(ytDlpReason(stderr())));
          return;
        }
        try {
          resolve(JSON.parse(stdout()) as T);
        } catch (err) {
          reject(err as Error);
        }
      });
    });
  }

  /**
   * Streams the audio as Opus packets for Discord. When YouTube already has an
   * Opus audio format, yt-dlp's WebM output is played as is; otherwise ffmpeg
   * transcodes it to Ogg/Opus.
   */
  createStream(track: Track): AudioStream {
    return track.hasOpusAudio
      ? this.supervise(track.url, StreamType.WebmOpus, () =>
          this.passthroughPipeline(track.url),
        )
      : this.supervise(track.url, StreamType.OggOpus, () =>
          this.transcodedPipeline(track.url),
        );
  }

  private passthroughPipeline(url: string): Pipeline {
    const ytdlp = this.spawnYtDlp('bestaudio[acodec=opus]', url);
    return {
      output: ytdlp.stdout,
      processes: [{ name: 'yt-dlp', proc: ytdlp, reason: ytDlpReason }],
    };
  }

  private transcodedPipeline(url: string): Pipeline {
    const ytdlp = this.spawnYtDlp('bestaudio/best', url);
    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-loglevel',
        'error',
        '-i',
        'pipe:0',
        '-vn',
        '-c:a',
        'libopus',
        '-b:a',
        '128k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-f',
        'ogg',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    // ffmpeg only sees the end of a successful download. Otherwise it could fail
    // on the truncated input first and hide yt-dlp's error.
    ytdlp.stdout.pipe(ffmpeg.stdin, { end: false });
    ytdlp.on('close', (code) => {
      if (code === 0) ffmpeg.stdin.end();
    });
    // EPIPE when ffmpeg exits first; the close handlers report the real cause.
    ffmpeg.stdin.on('error', () => undefined);

    return {
      output: ffmpeg.stdout,
      processes: [
        { name: 'yt-dlp', proc: ytdlp, reason: ytDlpReason },
        { name: 'ffmpeg', proc: ffmpeg, reason: (stderr) => stderr.trim() },
      ],
    };
  }

  private spawnYtDlp(format: string, url: string) {
    const args = [
      ...YTDLP_COMMON_ARGS,
      '--no-playlist',
      '-f',
      format,
      '-o',
      '-',
      url,
    ];
    return spawn('yt-dlp', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  }

  /**
   * Runs a pipeline into a stable stream. YouTube refuses some downloads with
   * an intermittent 403, so those are retried from scratch (yt-dlp then gets a
   * new media URL) unless audio already came out. Any other failure destroys
   * the stream, so the audio player reports it and moves on. A deliberate
   * `kill()` stays silent.
   */
  private supervise(
    url: string,
    type: AudioStream['type'],
    startPipeline: () => Pipeline,
  ): AudioStream {
    const stream = new PassThrough();
    let stop: () => void;

    const run = (attempt: number) => {
      const { output, processes } = startPipeline();
      let stopped = false;
      let hasAudio = false;
      let running = processes.length;

      stop = () => {
        stopped = true;
        output.unpipe(stream);
        for (const { proc } of processes) proc.kill('SIGKILL');
      };
      const fail = (name: string, reason: string) => {
        if (stopped) return;
        stop();
        if (!hasAudio && attempt < STREAM_ATTEMPTS && isForbidden(reason)) {
          this.logger.warn(
            `${name} got a 403 for ${url}, retrying (attempt ${attempt} of ${STREAM_ATTEMPTS})`,
          );
          const retry = setTimeout(
            () => run(attempt + 1),
            STREAM_RETRY_DELAY_MS,
          );
          stop = () => clearTimeout(retry);
          return;
        }
        this.logger.warn(`${name} failed for ${url}: ${reason}`);
        stream.destroy(new Error(`${name}: ${reason}`));
      };

      output.once('data', () => {
        hasAudio = true;
      });
      // Ended below instead, once every process is known to have succeeded.
      output.pipe(stream, { end: false });

      for (const { name, proc, reason } of processes) {
        const stderr = collect(proc.stderr);
        proc.on('error', (err) => fail(name, err.message));
        proc.on('close', (code) => {
          if (code !== 0) {
            fail(name, reason(stderr()) || `exit ${code}`);
          } else if (--running === 0 && !stopped) {
            stream.end();
          }
        });
      }
    };

    run(1);
    return { stream, type, kill: () => stop() };
  }
}

function isForbidden(reason: string): boolean {
  return reason.includes('HTTP Error 403');
}

function collect(stream: Readable): () => string {
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  return () => Buffer.concat(chunks).toString();
}

/** Turns "ERROR: [youtube] id: This video is unavailable" into the reason. */
function ytDlpReason(stderr: string): string {
  const line =
    stderr
      .split('\n')
      .reverse()
      .find((l) => l.startsWith('ERROR:')) ?? stderr.trim();
  return (
    line.replace(/^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?/, '').trim() ||
    'erro desconhecido'
  );
}
