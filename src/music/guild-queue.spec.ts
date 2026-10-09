import { GuildQueue } from './guild-queue.js';
import type { Track } from './track.js';

const track = (title: string): Track => ({
  url: `https://www.youtube.com/watch?v=${title}`,
  title,
  durationSec: 60,
  requestedBy: 'user',
  hasOpusAudio: true,
});

describe('GuildQueue', () => {
  let queue: GuildQueue;

  beforeEach(() => {
    queue = new GuildQueue();
  });

  it('starts empty', () => {
    expect(queue.size).toBe(0);
    expect(queue.list()).toEqual([]);
    expect(queue.dequeue()).toBeUndefined();
  });

  it('enqueues at the end and returns the 1-based position', () => {
    expect(queue.enqueue(track('a'))).toBe(1);
    expect(queue.enqueue(track('b'))).toBe(2);
    expect(queue.list().map((t) => t.title)).toEqual(['a', 'b']);
  });

  it('dequeues in FIFO order', () => {
    queue.enqueue(track('a'));
    queue.enqueue(track('b'));
    expect(queue.dequeue()?.title).toBe('a');
    expect(queue.dequeue()?.title).toBe('b');
    expect(queue.dequeue()).toBeUndefined();
  });

  it('removeLast removes the most recently added track', () => {
    queue.enqueue(track('a'));
    queue.enqueue(track('b'));
    expect(queue.removeLast()?.title).toBe('b');
    expect(queue.list().map((t) => t.title)).toEqual(['a']);
  });

  it('removeLast on an empty queue returns undefined', () => {
    expect(queue.removeLast()).toBeUndefined();
  });

  it('removeAt removes the track at the given 1-based position', () => {
    queue.enqueue(track('a'));
    queue.enqueue(track('b'));
    queue.enqueue(track('c'));
    expect(queue.removeAt(2)?.title).toBe('b');
    expect(queue.list().map((t) => t.title)).toEqual(['a', 'c']);
  });

  it('removeAt handles the first and last positions', () => {
    queue.enqueue(track('a'));
    queue.enqueue(track('b'));
    queue.enqueue(track('c'));
    expect(queue.removeAt(1)?.title).toBe('a');
    expect(queue.removeAt(2)?.title).toBe('c');
    expect(queue.list().map((t) => t.title)).toEqual(['b']);
  });

  it.each([0, -1, 3, 1.5])(
    'removeAt(%s) is out of range and leaves the queue untouched',
    (position) => {
      queue.enqueue(track('a'));
      queue.enqueue(track('b'));
      expect(queue.removeAt(position)).toBeUndefined();
      expect(queue.size).toBe(2);
    },
  );

  it('list returns a copy that cannot mutate the queue', () => {
    queue.enqueue(track('a'));
    const listed = queue.list() as Track[];
    listed.pop();
    expect(queue.size).toBe(1);
  });

  it('clear empties the queue', () => {
    queue.enqueue(track('a'));
    queue.clear();
    expect(queue.size).toBe(0);
  });
});
