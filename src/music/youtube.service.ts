import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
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

export interface AudioStream {
  /** Ogg/Opus audio, ready for `StreamType.OggOpus`. */
  stream: Readable;
  kill(): void;
}

interface YtDlpMetadata {
  title?: string;
  duration?: number | null;
  webpage_url?: string;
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
          });
        } catch (err) {
          reject(err as Error);
        }
      });
    });
  }

  /** Streams the audio as Ogg/Opus: yt-dlp downloads, ffmpeg transcodes. */
  createStream(url: string): AudioStream {
    const ytdlp = spawn(
      'yt-dlp',
      ['-f', 'bestaudio/best', ...YTDLP_COMMON_ARGS, '-o', '-', url],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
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

    let killed = false;
    const fail = (source: string, reason: string) => {
      if (killed) return;
      this.logger.warn(`${source} failed for ${url}: ${reason}`);
      ffmpeg.stdout.destroy(new Error(`${source}: ${reason}`));
      kill();
    };
    const kill = () => {
      killed = true;
      ytdlp.kill('SIGKILL');
      ffmpeg.kill('SIGKILL');
    };

    const ytdlpErr = collect(ytdlp.stderr);
    const ffmpegErr = collect(ffmpeg.stderr);
    ytdlp.stdout.pipe(ffmpeg.stdin);
    // EPIPE when ffmpeg exits first; the close handlers report the real cause.
    ffmpeg.stdin.on('error', () => undefined);

    ytdlp.on('error', (err) => fail('yt-dlp', err.message));
    ffmpeg.on('error', (err) => fail('ffmpeg', err.message));
    ytdlp.on('close', (code) => {
      if (code !== 0) fail('yt-dlp', ytDlpReason(ytdlpErr()));
    });
    ffmpeg.on('close', (code) => {
      if (code !== 0) fail('ffmpeg', ffmpegErr().trim() || `exit ${code}`);
    });

    return { stream: ffmpeg.stdout, kill };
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
