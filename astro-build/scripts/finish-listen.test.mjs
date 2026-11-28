import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { sha256, splitScript } from './listen-lib.mjs';
import {
  TARGET_WORDS_PER_MINUTE, TEMPO_RANGE, AUDIO_TARGETS, tempoFor, countWords, parseConcat,
  finishReview, finishedName, measure, assertFinished,
} from './finish-listen.mjs';

// These tests make short tones with ffmpeg. They never call ElevenLabs.
const ffmpegMissing = ['ffmpeg', 'ffprobe'].some((command) => spawnSync(command, ['-version']).status !== 0);
const media = { skip: ffmpegMissing && 'ffmpeg and ffprobe are required for the finishing tests' };
if (ffmpegMissing) console.warn('[finish-listen.test] SKIPPING media tests: install ffmpeg to run them.');

const ffmpeg = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 60000 });
const temp = (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'signal-finish-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
// A long word keeps each 4,500-character chunk short in seconds.
const WORD = 'pneumonoultramicroscopicsilicovolcanoconiosis';
const paragraph = (words) => Array(words).fill(WORD).join(' ');
const tone = (path, seconds, { expression = '0.125*sin(2*PI*220*t)', args = ['-b:a', '128k'] } = {}) =>
  ffmpeg('-f', 'lavfi', '-i', `aevalsrc=${expression}:s=44100:d=${seconds}`, '-ac', '1', '-c:a', 'libmp3lame', ...args, path);

// Builds a generated review: script, cached chunks with receipts, chunk list and raw take.
function review(t, { rawWpm = [140, 150], expression } = {}) {
  const directory = temp(t);
  const cache = join(directory, 'cache');
  mkdirSync(cache);
  const script = rawWpm.map(() => paragraph(95)).join('\n\n') + '\n';
  const parts = splitScript(script);
  assert.equal(parts.length, rawWpm.length);
  const fingerprints = parts.map((text, index) => {
    const fingerprint = randomBytes(32).toString('hex');
    const path = join(cache, `${fingerprint}.mp3`);
    tone(path, countWords(text) / rawWpm[index] * 60, { expression });
    writeFileSync(join(cache, `${fingerprint}.json`), JSON.stringify({ fingerprint, sha256: sha256(readFileSync(path)) }));
    return fingerprint;
  });
  const concat = join(cache, 'an-essay.concat.txt');
  writeFileSync(concat, fingerprints.map((fingerprint) => `file '${fingerprint}.mp3'`).join('\n') + '\n');
  const raw = join(directory, 'an-essay-british-v1-raw.mp3');
  ffmpeg('-f', 'concat', '-safe', '1', '-i', concat, '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', raw);
  writeFileSync(join(directory, 'an-essay.txt'), script);
  const essay = { slug: 'an-essay', status: 'ready-for-review', scriptFile: 'an-essay.txt', scriptSha256: sha256(script),
    audioFile: 'an-essay-british-v1-raw.mp3', sha256: sha256(readFileSync(raw)), durationSeconds: 1 };
  writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ version: 1, essays: [essay] }, null, 2) + '\n');
  return { directory, raw, cache, fingerprints, words: countWords(script) };
}
const manifestOf = (directory) => JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));

test('tempo comes from chunk words and seconds', () => {
  assert.equal(TARGET_WORDS_PER_MINUTE, 155);
  const { rawWpm, tempo } = tempoFor({ words: 310, seconds: 150 });
  assert.equal(rawWpm, 124);
  assert.equal(tempo, 1.25);
  assert.equal(tempoFor({ words: 155, seconds: 60 }).tempo, 1);
  assert.ok(Math.abs(tempoFor({ words: 145, seconds: 60, targetWpm: 145 }).tempo - 1) < 1e-12);
  assert.equal(countWords('  One two\n\nthree\tfour. '), 4);
});

test('a tempo outside the sane range is refused and names the chunk', () => {
  assert.deepEqual(TEMPO_RANGE, { min: 0.9, max: 1.25 });
  assert.throws(() => tempoFor({ words: 100, seconds: 60, chunk: 2 }), /Chunk 2 runs 100\.0 words a minute.*tempo 1\.5500/);
  assert.throws(() => tempoFor({ words: 180, seconds: 60, chunk: 3 }), /Chunk 3 .*tempo 0\.8611/);
  assert.doesNotThrow(() => tempoFor({ words: 124, seconds: 60 }));
  assert.throws(() => tempoFor({ words: 0, seconds: 60 }), /no words/);
});

test('the chunk list accepts only generated cache filenames', () => {
  const hex = 'a'.repeat(64);
  assert.deepEqual(parseConcat(`file '${hex}.mp3'\n`), [hex]);
  for (const line of [`file '../${hex}.mp3'`, `file '/etc/${hex}.mp3'`, `file '${hex}.wav'`, `file 'subfile,,${hex}.mp3'`]) {
    assert.throws(() => parseConcat(line), /unexpected line/);
  }
  assert.equal(finishedName('a-british-v1-raw.mp3'), 'a-british-v1.mp3');
  assert.throws(() => finishedName('a-british-v1.mp3'), /raw take/);
});

test('finishing writes the paced file and updates only the manifest entry', media, (t) => {
  const { directory, raw, words } = review(t);
  const rawBytes = readFileSync(raw);
  const [essay] = finishReview({ directory });
  assert.deepEqual(readFileSync(raw), rawBytes, 'raw take untouched');
  const [recorded] = manifestOf(directory).essays;
  assert.deepEqual(recorded, essay);
  assert.equal(recorded.audioFile, 'an-essay-british-v1.mp3');
  assert.equal(recorded.status, 'ready-for-review');
  assert.ok(!JSON.stringify(recorded).includes('approved'));
  const finished = readFileSync(join(directory, recorded.audioFile));
  assert.equal(recorded.sha256, sha256(finished));
  const p = recorded.postProcessing;
  assert.equal(p.sourceAudioFile, 'an-essay-british-v1-raw.mp3');
  assert.equal(p.sourceSha256, sha256(rawBytes));
  assert.equal(p.timeStretch, true);
  assert.equal(p.pitchCorrection, false);
  assert.equal(p.timeStretchDetail.targetWordsPerMinute, 155);
  assert.equal(p.timeStretchDetail.words, words);
  assert.equal(p.timeStretchDetail.rawWordsPerMinuteByChunk.length, 2);
  for (const [index, expected] of [140, 150].entries()) {
    // MP3 encoder padding moves the measured pace slightly below the requested pace.
    assert.ok(Math.abs(p.timeStretchDetail.rawWordsPerMinuteByChunk[index] - expected) < 1.5);
    assert.ok(Math.abs(p.timeStretchDetail.tempoByChunk[index] - 155 / p.timeStretchDetail.rawWordsPerMinuteByChunk[index]) < 0.001);
  }
  assert.ok(Math.abs(p.timeStretchDetail.finishedWordsPerMinute - 155) <= 155 * AUDIO_TARGETS.paceTolerance);
  assert.ok(p.meanVolumeDb >= -23 && p.meanVolumeDb <= -18);
  assert.ok(p.truePeakDBFS <= -3 && p.samplePeakDb <= -3);
  assert.deepEqual([p.bitRate, p.constantBitRate, p.channels, p.sampleRate], [192000, true, 1, 44100]);
  assert.deepEqual([p.headSilenceSeconds, p.tailSilenceSeconds], [0.6, 2]);
  assert.equal(recorded.durationSeconds, Number(measure(join(directory, recorded.audioFile)).durationSeconds.toFixed(3)));
  assert.throws(() => finishReview({ directory }), /No raw takes/);
});

test('--wpm overrides the target pace', media, (t) => {
  const { directory } = review(t, { rawWpm: [140] });
  const [essay] = finishReview({ directory, targetWpm: 145 });
  assert.equal(essay.postProcessing.timeStretchDetail.targetWordsPerMinute, 145);
  assert.ok(Math.abs(essay.postProcessing.timeStretchDetail.finishedWordsPerMinute - 145) <= 145 * 0.02);
});

test('an out-of-range chunk stops finishing without writing a file or changing the manifest', media, (t) => {
  const { directory } = review(t, { rawWpm: [150, 110] });
  const before = readFileSync(join(directory, 'manifest.json'), 'utf8');
  assert.throws(() => finishReview({ directory }), /Chunk 2 runs 1\d\d\.\d words a minute/);
  assert.equal(readFileSync(join(directory, 'manifest.json'), 'utf8'), before);
  assert.equal(existsSync(join(directory, 'an-essay-british-v1.mp3')), false);
});

test('finishing refuses a changed raw take, a stale chunk list or a tampered chunk', media, (t) => {
  const changed = review(t);
  writeFileSync(changed.raw, Buffer.concat([readFileSync(changed.raw), Buffer.from('x')]));
  assert.throws(() => finishReview({ directory: changed.directory }), /raw take does not match/);

  const stale = review(t);
  const extra = join(stale.cache, 'extra.mp3');
  tone(extra, 5);
  ffmpeg('-i', stale.raw, '-i', extra, '-filter_complex', 'concat=n=2:v=0:a=1', '-c:a', 'libmp3lame', '-b:a', '128k', join(stale.directory, 'longer.mp3'));
  writeFileSync(stale.raw, readFileSync(join(stale.directory, 'longer.mp3')));
  const manifest = manifestOf(stale.directory);
  manifest.essays[0].sha256 = sha256(readFileSync(stale.raw));
  writeFileSync(join(stale.directory, 'manifest.json'), JSON.stringify(manifest));
  assert.throws(() => finishReview({ directory: stale.directory }), /chunk list is stale/);

  const tampered = review(t);
  writeFileSync(join(tampered.cache, `${tampered.fingerprints[1]}.mp3`), Buffer.from('not the receipt bytes'));
  assert.throws(() => finishReview({ directory: tampered.directory }), /does not match its receipt/);
});

test('a linear gain that cannot meet loudness and peak together is refused', media, (t) => {
  // A quiet tone with loud clicks: raising the mean to -23 dB would clip the clicks.
  const { directory } = review(t, { rawWpm: [140], expression: '0.005*sin(2*PI*220*t)+if(lt(mod(t\\,4)\\,0.002)\\,0.9\\,0)' });
  assert.throws(() => finishReview({ directory }), /linear gain cannot meet both/);
  assert.equal(existsSync(join(directory, 'an-essay-british-v1.mp3')), false);
});

test('the post-write gate rejects each target it checks', media, (t) => {
  const directory = temp(t);
  const seconds = 30;
  const words = Math.round(155 * (seconds - 2.6) / 60);
  const make = (name, options) => { const path = join(directory, `${name}.mp3`); tone(path, seconds, options); return measure(path); };
  const finished = ['-b:a', '192k', '-ar', '44100'];
  const good = make('good', { expression: '0.11*sin(2*PI*220*t)', args: finished });
  assert.doesNotThrow(() => assertFinished(good, { words }));
  const cases = [
    ['off pace', good, { words: words + 40 }, /pace/],
    ['too quiet', make('quiet', { expression: '0.05*sin(2*PI*220*t)', args: finished }), { words }, /mean volume/],
    ['too loud', make('loud', { expression: '0.3*sin(2*PI*220*t)', args: finished }), { words }, /mean volume/],
    ['peak too high', make('peak', { expression: '0.1*sin(2*PI*220*t)+if(lt(mod(t\\,4)\\,0.002)\\,0.85\\,0)', args: finished }), { words }, /peak/],
    ['128 kbps', make('low-rate', { expression: '0.11*sin(2*PI*220*t)', args: ['-b:a', '128k', '-ar', '44100'] }), { words }, /bit rate 128000/],
    ['variable bit rate', make('vbr', { expression: '0.11*sin(2*PI*220*t)', args: ['-q:a', '2', '-ar', '44100'] }), { words }, /variable bit rate/],
    ['48 kHz', make('rate', { expression: '0.11*sin(2*PI*220*t)', args: [...finished.slice(0, 2), '-ar', '48000'] }), { words }, /sample rate 48000/],
  ];
  const stereoPath = join(directory, 'stereo.mp3');
  ffmpeg('-f', 'lavfi', '-i', `aevalsrc=0.11*sin(2*PI*220*t):s=44100:d=${seconds}`, '-ac', '2', '-c:a', 'libmp3lame', ...finished, stereoPath);
  cases.push(['stereo', measure(stereoPath), { words }, /2 channels/]);
  for (const [label, measured, options, pattern] of cases) {
    assert.throws(() => assertFinished(measured, options), pattern, label);
  }
  assert.equal(good.constantBitRate, true);
  assert.equal(cases.find(([label]) => label === 'variable bit rate')[1].constantBitRate, false);
});
