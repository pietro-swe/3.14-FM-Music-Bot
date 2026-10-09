import { parseYoutubeUrl } from './youtube-url.js';

describe('parseYoutubeUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtube.com/watch?v=dQw4w9WgXcQ&t=42s', 'dQw4w9WgXcQ'],
    ['http://m.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=abc', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=xyz', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['  https://www.youtube.com/watch?v=dQw4w9WgXcQ  ', 'dQw4w9WgXcQ'],
    // A watch URL inside a playlist only plays the single video.
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123', 'dQw4w9WgXcQ'],
  ])('accepts the video %s', (input, id) => {
    expect(parseYoutubeUrl(input)).toEqual({
      kind: 'video',
      url: `https://www.youtube.com/watch?v=${id}`,
    });
  });

  it.each([
    [
      'https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG',
      'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG',
    ],
    [
      'https://youtube.com/playlist?list=UUuAXFkgsw1L7xaCfnd5JJOw&si=abc',
      'UUuAXFkgsw1L7xaCfnd5JJOw',
    ],
    [
      'https://music.youtube.com/playlist?list=OLAK5uy_abc-123',
      'OLAK5uy_abc-123',
    ],
  ])('accepts the playlist %s', (input, id) => {
    expect(parseYoutubeUrl(input)).toEqual({
      kind: 'playlist',
      url: `https://www.youtube.com/playlist?list=${id}`,
    });
  });

  it.each([
    'not a url',
    'https://vimeo.com/123456',
    'https://www.youtube.com/watch',
    'https://www.youtube.com/watch?v=short',
    'https://youtu.be/',
    'https://www.youtube.com/playlist',
    'https://www.youtube.com/playlist?list=',
    'https://www.youtube.com/playlist?list=bad%20id',
    'https://youtu.be/playlist?list=PL123',
    'https://evil.com/?x=youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
    'ftp://www.youtube.com/watch?v=dQw4w9WgXcQ',
  ])('rejects %s', (input) => {
    expect(parseYoutubeUrl(input)).toBeNull();
  });
});
