const VIDEO_ID = /^[\w-]{11}$/;
const WATCH_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

/**
 * Validates a YouTube video URL and normalizes it to the canonical watch URL.
 * Returns null for anything that is not a single YouTube video.
 */
export function parseYoutubeUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }

  let id: string | null = null;
  if (url.hostname === 'youtu.be') {
    id = url.pathname.slice(1);
  } else if (WATCH_HOSTS.has(url.hostname)) {
    if (url.pathname === '/watch') {
      id = url.searchParams.get('v');
    } else if (url.pathname.startsWith('/shorts/')) {
      id = url.pathname.slice('/shorts/'.length);
    }
  }

  return id && VIDEO_ID.test(id)
    ? `https://www.youtube.com/watch?v=${id}`
    : null;
}
