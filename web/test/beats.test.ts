import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { analyze, planCuts } from '../src/beats';
import type { Beat, Clip, CutOptions, Segment } from '../src/model';

const RATE = 16_000;

function addClick(samples: Float32Array, time: number, strength = 1, sampleRate = RATE) {
  const start = Math.round(time * sampleRate);
  const clickLength = 0.009 * sampleRate;
  for (let i = 0; i < clickLength && start + i < samples.length; i += 1) {
    samples[start + i] += strength * Math.cos(2 * Math.PI * 1_100 * i / sampleRate) * Math.exp(-i / (clickLength / 5));
  }
}

for (const bpm of [72, 100, 120, 147, 180]) {
  test(`tracks a ${bpm} BPM click track with its original phase`, () => {
    const sampleRate = bpm === 147 ? 44_100 : RATE;
    const samples = new Float32Array(12 * sampleRate);
    const expected: number[] = [];
    for (let time = 0.18; time < 11.95; time += 60 / bpm) {
      expected.push(time);
      addClick(samples, time, 1, sampleRate);
    }

    const analysis = analyze(samples, sampleRate);
    assert.ok(Math.abs(analysis.bpm - bpm) <= 2, `expected ${bpm} BPM, got ${analysis.bpm}`);
    assert.equal(analysis.beats.length, expected.length);
    for (const [index, beat] of analysis.beats.entries()) {
      assert.ok(Math.abs(beat.time - expected[index]) < 0.022, `beat ${index} was ${beat.time}, expected ${expected[index]}`);
      assert.ok(beat.strength >= 0 && beat.strength <= 1);
    }
    assert.equal(analysis.peaks.length, 2_000);
    assert.equal(Math.max(...analysis.peaks), 1);
  });
}

test('preserves a missing beat and ignores isolated transients', () => {
  const samples = new Float32Array(10 * RATE);
  for (let time = 0.2; time < 9.95; time += 0.5) {
    if (time < 2.1 || time > 2.3) addClick(samples, time);
  }
  addClick(samples, 2.46, 0.8);

  const analysis = analyze(samples, RATE);
  assert.ok(Math.abs(analysis.bpm - 120) <= 1);
  assert.equal(analysis.beats.length, 19);
  assert.ok(analysis.beats.every(({ time }) => Math.abs((time - 0.2) * 2 - Math.round((time - 0.2) * 2)) < 0.05));

  const oneClick = new Float32Array(5 * RATE);
  addClick(oneClick, 2);
  assert.deepEqual(analyze(oneClick, RATE).beats, []);
  assert.equal(analyze(oneClick, RATE).bpm, 0);
});

test('returns a flat waveform and no rhythm or cues for silence', () => {
  const { beats, bpm, peaks, accents, sections } = analyze(new Float32Array(4 * RATE), RATE);
  assert.deepEqual({ beats, bpm, accents, sections }, { beats: [], bpm: 0, accents: [], sections: [] });
  assert.equal(peaks.length, 2_000);
  assert.ok(peaks.every((peak) => peak === 0));
});

test('finds a sustained energy change', () => {
  const samples = new Float32Array(8 * RATE);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = Math.sin(2 * Math.PI * 240 * i / RATE) * (i < 4 * RATE ? 0.05 : 0.65);
  }
  const analysis = analyze(samples, RATE);
  assert.ok(analysis.sections.some((time) => Math.abs(time - 4) < 0.25));
  assert.deepEqual(analysis.beats, []);
});

test('tracks the bundled demo audio and its kick accents', () => {
  const audio = readFileSync(new URL('../public/demo/beat.wav', import.meta.url));
  const channels = audio.readUInt16LE(22);
  const sampleRate = audio.readUInt32LE(24);
  assert.equal(audio.readUInt16LE(34), 16);
  let chunk = 12;
  while (chunk < audio.length && audio.toString('ascii', chunk, chunk + 4) !== 'data') {
    const length = audio.readUInt32LE(chunk + 4);
    chunk += 8 + length + (length % 2);
  }
  assert.ok(chunk < audio.length);
  const samples = new Float32Array(audio.readUInt32LE(chunk + 4) / (2 * channels));
  for (let i = 0; i < samples.length; i += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sum += audio.readInt16LE(chunk + 8 + 2 * (i * channels + channel));
    }
    samples[i] = sum / (32_768 * channels);
  }

  const analysis = analyze(samples, sampleRate);
  assert.ok(Math.abs(analysis.bpm - 120) <= 1, `expected 120 BPM, got ${analysis.bpm}`);
  assert.equal(analysis.beats.length, 32);
  assert.ok(analysis.beats.every(({ time }, index) => Math.abs(time - index / 2) < 0.03));
  assert.ok(analysis.accents.length >= 8);
});

const options: CutOptions = { every: 2, strongOnly: false, minDuration: 0.45, maxDuration: 1.6, seed: 23 };
const beats: Beat[] = Array.from({ length: 13 }, (_, index) => ({ time: index * 0.5, strength: index % 2 === 0 ? 0.9 : 0.4 }));

function clip(id: string, duration: number, kind: Clip['kind'] = 'video'): Clip {
  return { id, duration, kind, name: id, url: '', thumb: '', width: 1920, height: 1080 };
}

function checkCoverage(plan: Segment[], duration: number) {
  let cursor = 0;
  const ids = new Set<string>();
  for (const segment of plan) {
    assert.equal(segment.start, cursor);
    assert.ok(segment.end > segment.start);
    assert.ok(!ids.has(segment.id));
    ids.add(segment.id);
    cursor = segment.end;
  }
  assert.equal(cursor, duration);
}

test('creates repeatable, seed-dependent cuts aligned to eligible beats', () => {
  const clips = [clip('a', 3), clip('b', 3), clip('still', 0, 'image')];
  const plan = planCuts(clips, 6, beats, options, []);
  assert.deepEqual(plan, planCuts(clips, 6, beats, options, []));
  assert.notDeepEqual(plan, planCuts(clips, 6, beats, { ...options, seed: 24 }, []));
  assert.deepEqual(plan.map(({ end }) => end), [1, 2, 3, 4, 5, 6]);
  checkCoverage(plan, 6);
  for (const segment of plan) {
    const asset = clips.find(({ id }) => id === segment.clipId)!;
    if (asset.kind === 'video') assert.ok(segment.offset + segment.end - segment.start <= asset.duration + 1e-7);
  }
});

test('preserves locks exactly while filling gaps and avoids their generated ID collisions', () => {
  const clips = [clip('a', 3), clip('b', 3)];
  const lock: Segment = { id: 'cut-0', clipId: 'b', start: 1.9, end: 4.25, offset: 0.41, locked: true };
  const plan = planCuts(clips, 6, beats, options, [lock]);
  assert.strictEqual(plan.find(({ locked }) => locked), lock);
  checkCoverage(plan, 6);
  for (const segment of plan.filter(({ locked }) => !locked)) {
    assert.ok(segment.end - segment.start >= options.minDuration - 1e-7);
    assert.ok(segment.end - segment.start <= options.maxDuration + 1e-7);
  }
});

test('uses manual markers with strong-only and beat subdivisions enabled', () => {
  const marks: Beat[] = [...beats, { time: 0.75, strength: 0.3, manual: true }];
  const plan = planCuts([clip('a', 3)], 2, marks, { ...options, every: 8, strongOnly: true }, []);
  assert.equal(plan[0].end, 0.75);
  checkCoverage(plan, 2);
});

test('selects subdivisions in time order before applying the strength threshold', () => {
  const marks: Beat[] = [
    { time: 1, strength: 0.9 },
    { time: 0, strength: 1 },
    { time: 0.25, strength: 1 },
    { time: 0.5, strength: 0.6 },
    { time: 0.75, strength: 1 },
  ];
  const plan = planCuts([clip('a', 3)], 2, marks, { ...options, strongOnly: true, maxDuration: 2 }, []);
  assert.deepEqual(plan.map(({ end }) => end), [1, 2]);
});

test('keeps a feasible tail and covers gaps with conflicting minimum and maximum durations', () => {
  const clips = [clip('a', 10)];
  const constrained = { ...options, minDuration: 0.9, maxDuration: 1.2 };
  const feasible = planCuts(clips, 2.2, [{ time: 1.18, strength: 1 }], constrained, []);
  checkCoverage(feasible, 2.2);
  assert.ok(feasible.every(({ start, end }) => end - start >= 0.9 && end - start <= 1.2));

  const impossible = planCuts(clips, 1.5, [], constrained, []);
  checkCoverage(impossible, 1.5);
  assert.deepEqual(impossible.map(({ end }) => end), [0.75, 1.5]);
});

test('prefers media long enough for a cut and allows short footage to loop', () => {
  const short = clip('short', 0.2);
  const still = clip('still', 0, 'image');
  const withImage = planCuts([short, still], 2.4, [], options, []);
  checkCoverage(withImage, 2.4);
  assert.ok(withImage.every(({ clipId, offset }) => clipId === 'still' && offset === 0));

  const loops = planCuts([short], 2.4, [], options, []);
  checkCoverage(loops, 2.4);
  assert.ok(loops.every(({ clipId, offset }) => clipId === 'short' && offset === 0));
});
