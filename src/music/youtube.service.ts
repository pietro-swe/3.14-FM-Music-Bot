import { type ChildProcessByStdio, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { StreamType } from '@discordjs/voice';
import { Injectable, Logger } from '@nestjs/common';
import { MusicError, VideoUnavailableError } from './music.errors.js';
import type { Track } from './track.js';

const YTDLP_COMMON_ARGS = ['--no-warnings', '--quiet', '--js-runtimes', 'node'];
const RESOLVE_TIMEOUT_MS = 30_000;
/** Only the first tracks of a playlist are queued. */
export const PLAYLIST_LIMIT = 30;

type PipedProcess = ChildProcessByStdio<Writable | null, Readable, Readable>;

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
      ? this.passthroughStream(track.url)
      : this.transcodedStream(track.url);
  }

  private passthroughStream(url: string): AudioStream {
    const ytdlp = this.spawnYtDlp('bestaudio[acodec=opus]', url);
    return this.supervise(url, ytdlp.stdout, StreamType.WebmOpus, [
      ['yt-dlp', ytdlp, ytDlpReason],
    ]);
  }

  private transcodedStream(url: string): AudioStream {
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
    ytdlp.stdout.pipe(ffmpeg.stdin);
    // EPIPE when ffmpeg exits first; the close handlers report the real cause.
    ffmpeg.stdin.on('error', () => undefined);

    return this.supervise(url, ffmpeg.stdout, StreamType.OggOpus, [
      ['yt-dlp', ytdlp, ytDlpReason],
      ['ffmpeg', ffmpeg, (stderr) => stderr.trim()],
    ]);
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
   * Fails `output` when any process dies with an error, so the audio player
   * reports it and moves on. A deliberate `kill()` stays silent.
   */
  private supervise(
    url: string,
    output: Readable,
    type: AudioStream['type'],
    processes: [
      name: string,
      proc: PipedProcess,
      reason: (stderr: string) => string,
    ][],
  ): AudioStream {
    let killed = false;
    const kill = () => {
      killed = true;
      for (const [, proc] of processes) proc.kill('SIGKILL');
    };
    const fail = (name: string, reason: string) => {
      if (killed) return;
      this.logger.warn(`${name} failed for ${url}: ${reason}`);
      output.destroy(new Error(`${name}: ${reason}`));
      kill();
    };

    for (const [name, proc, reason] of processes) {
      const stderr = collect(proc.stderr);
      proc.on('error', (err) => fail(name, err.message));
      proc.on('close', (code) => {
        if (code !== 0) fail(name, reason(stderr()) || `exit ${code}`);
      });
    }
    return { stream: output, type, kill };
  }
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
