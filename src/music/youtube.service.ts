import { type ChildProcessByStdio, spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { StreamType } from '@discordjs/voice';
import { Injectable, Logger } from '@nestjs/common';
import { MusicError } from './music.errors.js';
import type { Track } from './track.js';

const YTDLP_COMMON_ARGS = [
  '--no-playlist',
  '--no-warnings',
  '--quiet',
  '--js-runtimes',
  'node',
];
const RESOLVE_TIMEOUT_MS = 30_000;

type PipedProcess = ChildProcessByStdio<Writable | null, Readable, Readable>;

export interface AudioStream {
  stream: Readable;
  type: StreamType.WebmOpus | StreamType.OggOpus;
  kill(): void;
}

interface YtDlpMetadata {
  title?: string;
  duration?: number | null;
  webpage_url?: string;
  formats?: { acodec?: string; vcodec?: string }[];
}

@Injectable()
export class YoutubeService {
  private readonly logger = new Logger(YoutubeService.name);

  /** Fetches the video metadata. `url` must already be validated. */
  resolve(url: string, requestedBy: string): Promise<Track> {
    return new Promise((resolve, reject) => {
      const proc = spawn('yt-dlp', [
        '--dump-single-json',
        ...YTDLP_COMMON_ARGS,
        url,
      ]);
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      proc.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      proc.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));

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
          const reason = ytDlpReason(Buffer.concat(stderr).toString());
          reject(new MusicError(`Não consegui carregar esse vídeo: ${reason}`));
          return;
        }
        try {
          const meta = JSON.parse(
            Buffer.concat(stdout).toString(),
          ) as YtDlpMetadata;
          resolve({
            url: meta.webpage_url ?? url,
            title: meta.title ?? url,
            durationSec: meta.duration ?? 0,
            requestedBy,
            hasOpusAudio: (meta.formats ?? []).some(
              (f) => f.acodec === 'opus' && f.vcodec === 'none',
            ),
          });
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
    const args = ['-f', format, ...YTDLP_COMMON_ARGS, '-o', '-', url];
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
