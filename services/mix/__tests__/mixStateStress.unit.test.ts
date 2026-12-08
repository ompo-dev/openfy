import { applyMixGroupEffects, insertMixClipCopy, insertMixGroupCopy, mixDuration, mixTimeline, moveMixGroup, placeMixClip, slipMixClip, splitMixClip, splitMixGroup, trimMixGroup, validateMixClips, type MixClip } from '../mixTimeline';
import type { CatalogTrackInput } from '../../library/catalogLibrary';

const tracks = [{ spotifyId: 'source', duration_ms: 60000 }] as CatalogTrackInput[];
const make = (count: number): MixClip[] => Array.from({ length: count }, (_, i) => ({
  id: 'c' + i, trackId: 'source', sourceStartMs: 0, sourceEndMs: 1000, volume: 1, lane: i % 8,
}));

it('rejects invalid state transitions without modifying the original state', () => {
  const full = make(200);
  const clips = make(16);
  const group = mixTimeline(clips).slice(0, 2);
  expect(splitMixClip(full, 'c0', 500)).toBe(full);
  expect(splitMixClip(clips, 'c0', NaN)).toBe(clips);
  expect(insertMixGroupCopy(clips, group, ['dup', 'dup'], 0)).toBe(clips);
  expect(insertMixGroupCopy(clips, group, ['c0', 'new'], 0)).toBe(clips);
  expect(applyMixGroupEffects(clips, new Set(['c0']), { volume: Infinity })).toBe(clips);
  expect(applyMixGroupEffects(clips, new Set(['c0']), { fadeInMs: -1 })).toBe(clips);
  validateMixClips(clips, tracks);
});

it('does not partially split a selection when there is only room for one new clip', () => {
  const ids = new Set(['c0', 'c1']);
  const almostFull = make(199);
  expect(splitMixGroup(almostFull, ids, 500)).toBe(almostFull);
  const enoughRoom = make(198);
  const result = splitMixGroup(enoughRoom, ids, 500);
  expect(result).toHaveLength(200);
  validateMixClips(result, tracks);
});

it('preserves valid states under 10000 deterministic edit operations at high clip counts', () => {
  let seed = 173, clips = make(192);
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  const start = performance.now();
  const times: number[] = [];
  for (let i = 0; i < 10000; i++) {
    const t = performance.now();
    const clip = clips[random() % clips.length];
    const lane = random() % 8, position = random() % 60000;
    const selection = new Set([clip.id, clips[(i + 7) % clips.length].id]);
    if (i % 3 === 0) clips = placeMixClip(clips, clip.id, lane, position);
    else if (i % 3 === 1) clips = moveMixGroup(clips, selection, clip.id, lane, position);
    else clips = applyMixGroupEffects(clips, selection, { volume: (random() % 101) / 100 });
    validateMixClips(clips, tracks);
    times.push(performance.now() - t);
  }
  times.sort((a,b) => a-b);
  console.log('MIX_STRESS ' + JSON.stringify({ operations: 10000, clips: clips.length, elapsedMs: Math.round(performance.now()-start), p95Ms: times[9499], maxMs: times[9999] }));
}, 30000);

it('preserves source ranges, identity and limits through 5000 mixed edit and history transitions', () => {
  let clips = make(64), seed = 913;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 8; };
  const history: MixClip[][] = [];
  const start = performance.now();
  for (let i = 0; i < 5000; i++) {
    const entry = mixTimeline(clips)[random() % clips.length];
    const ids = new Set([entry.id]);
    const next = i % 8 === 0 ? splitMixGroup(clips, ids, (entry.startMs + entry.endMs) / 2) :
      i % 8 === 1 ? slipMixClip(clips, entry.id, random() % 60000, 60000) :
      i % 8 === 2 ? trimMixGroup(clips, ids, entry.id, [entry.sourceStartMs, entry.sourceEndMs + 250], () => 60000) :
      i % 8 === 3 ? insertMixClipCopy(clips, entry, 'copy-' + i, entry.lane, entry.endMs, true) :
      i % 8 === 4 && clips.length > 1 ? clips.filter(clip => clip.id !== entry.id) :
      i % 8 === 5 ? placeMixClip(clips, entry.id, random() % 8, random() % 60000) :
      i % 8 === 6 ? applyMixGroupEffects(clips, ids, { volume: (random() % 101) / 100 }) :
      history.pop() ?? clips;
    if (i % 8 !== 7 && next !== clips) {
      history.push(clips);
      if (history.length > 50) history.shift();
    }
    validateMixClips(next, tracks);
    expect(mixDuration(next)).toBe(mixTimeline(next).reduce((max, clip) => Math.max(max, clip.endMs), 0));
    clips = next;
  }
  console.log('MIX_MIXED_STRESS ' + JSON.stringify({ operations: 5000, clips: clips.length, elapsedMs: Math.round(performance.now()-start) }));
}, 30000);
