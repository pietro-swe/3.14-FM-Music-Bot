const VIDEO_ID = /^[\w-]{11}$/;
const PLAYLIST_ID = /^[\w-]+$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

export type YoutubeLink =
  { kind: 'video'; url: string } | { kind: 'playlist'; url: string };

/**
 * Validates a YouTube video or playlist URL and normalizes it to its canonical
 * form. A video opened inside a playlist (`watch?v=...&list=...`) counts as
 * just the video. Returns null for anything else.
 */
export function parseYoutubeUrl(input: string): YoutubeLink | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null;
  }

  if (YOUTUBE_HOSTS.has(url.hostname) && url.pathname === '/playlist') {
    const list = url.searchParams.get('list');
    return list && PLAYLIST_ID.test(list)
      ? {
          kind: 'playlist',
          url: `https://www.youtube.com/playlist?list=${list}`,
        }
      : null;
  }

  let id: string | null = null;
  if (url.hostname === 'youtu.be') {
    id = url.pathname.slice(1);
  } else if (YOUTUBE_HOSTS.has(url.hostname)) {
    if (url.pathname === '/watch') {
      id = url.searchParams.get('v');
    } else if (url.pathname.startsWith('/shorts/')) {
      id = url.pathname.slice('/shorts/'.length);
    }
  }

  return id && VIDEO_ID.test(id)
    ? { kind: 'video', url: `https://www.youtube.com/watch?v=${id}` }
    : null;
}
