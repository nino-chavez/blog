#!/usr/bin/env node
// Local finishing for private review recordings. Sets pace and loudness on the raw
// Eleven v3 take; never calls ElevenLabs, never approves or publishes anything.
import { readFileSync, writeFileSync, existsSync, renameSync, rmSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { REVIEW_DIR, readManifest, localFile, sha256, splitScript } from './listen-lib.mjs';

// ACX plans on "about 9,300 words equals one hour of finished audio" (155 a minute).
// https://www.acx.com/mp/blog/money-talks-paying-and-getting-paid-for-your-audiobook
export const TARGET_WORDS_PER_MINUTE = 155;
// Beyond this range atempo audibly distorts speech; refuse instead.
export const TEMPO_RANGE = Object.freeze({ min: 0.9, max: 1.25 });
// ACX Audio Submission Requirements: -23 to -18 dB RMS, peaks at or below -3 dB,
// 192 kbps or higher CBR MP3 at 44.1 kHz, 0.5-1 s room tone at the head, 1-5 s at the tail.
export const AUDIO_TARGETS = Object.freeze({
  meanVolumeDb: -22, meanVolumeMinDb: -23, meanVolumeMaxDb: -18,
  peakMaxDb: -3, peakHeadroomDb: -3.5,
  bitRate: 192000, channels: 1, sampleRate: 44100,
  headSilenceSeconds: 0.6, tailSilenceSeconds: 2,
  paceTolerance: 0.02,
});

const run = (command, args, timeout = 600000) => execFileSync(command, args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: 64 * 1024 * 1024 });
const round = (value, places) => Number(value.toFixed(places));

export const countWords = (text) => text.split(/\s+/).filter(Boolean).length;

export function tempoFor({ words, seconds, targetWpm = TARGET_WORDS_PER_MINUTE, chunk = 1 }) {
  if (!(words > 0) || !(seconds > 0)) throw new Error(`Chunk ${chunk} has no words or no duration.`);
  const rawWpm = words / (seconds / 60);
  const tempo = targetWpm / rawWpm;
  if (tempo < TEMPO_RANGE.min || tempo > TEMPO_RANGE.max) {
    throw new Error(`Chunk ${chunk} runs ${rawWpm.toFixed(1)} words a minute; reaching ${targetWpm} needs tempo ${tempo.toFixed(4)}, ` +
      `outside ${TEMPO_RANGE.min}-${TEMPO_RANGE.max}. Regenerate that chunk or choose another target; no file written.`);
  }
  return { rawWpm, tempo };
}

export function parseConcat(text) {
  return text.trim().split('\n').map((line) => {
    const match = /^file '([0-9a-f]{64})\.mp3'$/.exec(line);
    if (!match) throw new Error('Concat list holds an unexpected line; only generated cache filenames are accepted.');
    return match[1];
  });
}

export function duration(path) {
  const value = Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', path], 30000).trim());
  if (!Number.isFinite(value) || value <= 0) throw new Error(`No valid duration for ${path}.`);
  return value;
}

// ffmpeg prints filter summaries on stderr, which execFileSync does not return.
export function measure(path) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', path, '-af', 'volumedetect,ebur128=peak=true',
    '-f', 'null', '-'], { encoding: 'utf8', timeout: 600000, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Cannot measure ${path}: ${result.stderr}`);
  const log = result.stderr;
  const pick = (pattern, label) => {
    const values = [...log.matchAll(pattern)];
    if (!values.length) throw new Error(`ffmpeg reported no ${label} for ${path}.`);
    return Number(values.at(-1)[1]);
  };
  const stream = JSON.parse(run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries',
    'stream=codec_name,bit_rate,channels,sample_rate', '-of', 'json', path], 30000)).streams?.[0] || {};
  return {
    durationSeconds: duration(path),
    meanVolumeDb: pick(/mean_volume: (-?[\d.]+|-inf) dB/g, 'mean volume'),
    samplePeakDb: pick(/max_volume: (-?[\d.]+|-inf) dB/g, 'sample peak'),
    integratedLUFS: pick(/I:\s+(-?[\d.]+) LUFS/g, 'integrated loudness'),
    truePeakDBFS: pick(/Peak:\s+(-?[\d.]+) dBFS/g, 'true peak'),
    codec: stream.codec_name, bitRate: Number(stream.bit_rate), channels: Number(stream.channels),
    sampleRate: Number(stream.sample_rate), constantBitRate: isConstantBitRate(path),
  };
}

// LAME tags a CBR stream "Info" and a VBR stream "Xing" in the first frame.
export function isConstantBitRate(path) {
  const head = readFileSync(path).subarray(0, 64 * 1024);
  let offset = 0;
  if (head.subarray(0, 3).toString('latin1') === 'ID3') {
    offset = 10 + ((head[6] & 0x7f) << 21 | (head[7] & 0x7f) << 14 | (head[8] & 0x7f) << 7 | (head[9] & 0x7f));
  }
  const frame = head.subarray(offset, offset + 200).toString('latin1');
  if (frame.includes('Xing')) return false;
  return frame.includes('Info');
}

export function assertFinished(measured, { words, targetWpm = TARGET_WORDS_PER_MINUTE, targets = AUDIO_TARGETS }) {
  const problems = [];
  const speech = measured.durationSeconds - targets.headSilenceSeconds - targets.tailSilenceSeconds;
  const pace = speech > 0 ? words / (speech / 60) : 0;
  if (Math.abs(pace - targetWpm) > targetWpm * targets.paceTolerance) problems.push(`pace ${pace.toFixed(1)} words a minute (target ${targetWpm})`);
  if (!(measured.meanVolumeDb >= targets.meanVolumeMinDb && measured.meanVolumeDb <= targets.meanVolumeMaxDb)) {
    problems.push(`mean volume ${measured.meanVolumeDb} dB (allowed ${targets.meanVolumeMinDb} to ${targets.meanVolumeMaxDb})`);
  }
  const peak = Math.max(measured.samplePeakDb, measured.truePeakDBFS);
  if (!(peak <= targets.peakMaxDb)) problems.push(`peak ${peak} dB (allowed ${targets.peakMaxDb} or lower)`);
  if (measured.codec !== 'mp3') problems.push(`codec ${measured.codec}`);
  if (measured.bitRate !== targets.bitRate) problems.push(`bit rate ${measured.bitRate} (expected ${targets.bitRate})`);
  if (!measured.constantBitRate) problems.push('variable bit rate');
  if (measured.channels !== targets.channels) problems.push(`${measured.channels} channels (expected ${targets.channels})`);
  if (measured.sampleRate !== targets.sampleRate) problems.push(`sample rate ${measured.sampleRate} (expected ${targets.sampleRate})`);
  if (problems.length) throw new Error(`Finished recording is outside the targets: ${problems.join('; ')}.`);
  return { wordsPerMinute: pace };
}

export function finishedName(audioFile) {
  if (!audioFile.endsWith('-raw.mp3')) throw new Error('Only a raw take can be finished.');
  return audioFile.replace(/-raw\.mp3$/, '.mp3');
}

function chunkFiles(directory, essay, count) {
  const cacheDir = join(directory, 'cache');
  const raw = localFile(directory, essay.audioFile);
  const concat = join(cacheDir, `${essay.slug}.concat.txt`);
  if (!existsSync(concat)) {
    // The generator copies a single-chunk take straight to the raw file.
    if (count !== 1) throw new Error(`${essay.slug}: no chunk list for a ${count}-chunk script.`);
    return [raw];
  }
  const fingerprints = parseConcat(readFileSync(concat, 'utf8'));
  if (fingerprints.length !== count) throw new Error(`${essay.slug}: chunk list has ${fingerprints.length} files but the script splits into ${count}.`);
  return fingerprints.map((fingerprint) => {
    const path = join(cacheDir, `${fingerprint}.mp3`);
    const receipt = JSON.parse(readFileSync(join(cacheDir, `${fingerprint}.json`), 'utf8'));
    if (receipt.fingerprint !== fingerprint || receipt.sha256 !== sha256(readFileSync(path))) {
      throw new Error(`${essay.slug}: cached chunk ${fingerprint} does not match its receipt.`);
    }
    return path;
  });
}

export function finishEssay(essay, { directory = REVIEW_DIR, targetWpm = TARGET_WORDS_PER_MINUTE } = {}) {
  const targets = AUDIO_TARGETS;
  const rawName = essay.audioFile;
  const finalName = finishedName(rawName);
  const raw = localFile(directory, rawName);
  const destination = localFile(directory, finalName);
  if (existsSync(destination)) throw new Error(`${essay.slug}: ${finalName} already exists. Archive it before finishing again.`);
  const rawHash = sha256(readFileSync(raw));
  if (rawHash !== essay.sha256) throw new Error(`${essay.slug}: raw take does not match the hash recorded at generation.`);
  const script = readFileSync(localFile(directory, essay.scriptFile), 'utf8');
  if (sha256(script) !== essay.scriptSha256) throw new Error(`${essay.slug}: script changed since preparation.`);

  const parts = splitScript(script);
  const paths = chunkFiles(directory, essay, parts.length);
  const durations = paths.map(duration);
  const rawDuration = duration(raw);
  const sum = durations.reduce((a, b) => a + b, 0);
  if (Math.abs(sum - rawDuration) > 1) throw new Error(`${essay.slug}: chunks total ${sum.toFixed(1)} s but the raw take runs ${rawDuration.toFixed(1)} s; the chunk list is stale.`);
  const plan = parts.map((text, index) => ({ words: countWords(text),
    ...tempoFor({ words: countWords(text), seconds: durations[index], targetWpm, chunk: index + 1 }) }));
  const words = plan.reduce((total, chunk) => total + chunk.words, 0);
  const tempos = plan.map((chunk) => round(chunk.tempo, 4));

  const work = mkdtempSync(join(tmpdir(), 'listen-finish-'));
  const temporary = join(directory, `.${finalName}.partial`);
  try {
    // Pass 1: per-chunk tempo, join, pad. Float WAV so gain is applied once, without clipping.
    const stretched = join(work, 'stretched.wav');
    const head = Math.round(targets.headSilenceSeconds * 1000);
    const graph = tempos.map((tempo, index) => `[${index}:a]aresample=${targets.sampleRate},aformat=channel_layouts=mono,atempo=${tempo}[c${index}]`).join(';') +
      `;${tempos.map((_, index) => `[c${index}]`).join('')}concat=n=${tempos.length}:v=0:a=1,adelay=${head}:all=1,apad=pad_dur=${targets.tailSilenceSeconds}[out]`;
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...paths.flatMap((path) => ['-i', path]),
      '-filter_complex', graph, '-map', '[out]', '-c:a', 'pcm_f32le', stretched]);
    const before = measure(stretched);
    let gain = targets.meanVolumeDb - before.meanVolumeDb;
    const peakBefore = Math.max(before.samplePeakDb, before.truePeakDBFS);
    if (peakBefore + gain > targets.peakHeadroomDb) gain = targets.peakHeadroomDb - peakBefore;
    if (before.meanVolumeDb + gain < targets.meanVolumeMinDb) {
      throw new Error(`${essay.slug}: reaching ${targets.meanVolumeMinDb} dB mean would push peaks above ${targets.peakMaxDb} dB. ` +
        'A linear gain cannot meet both; a limiter is a separate decision.');
    }
    gain = round(gain, 2);
    // Pass 2: one linear gain, then CBR mono MP3. -write_xing keeps the LAME "Info" tag.
    run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', stretched, '-af', `volume=${gain}dB`,
      '-c:a', 'libmp3lame', '-b:a', '192k', '-ar', String(targets.sampleRate), '-ac', '1', '-write_xing', '1', '-f', 'mp3', temporary]);
    const measured = measure(temporary);
    const { wordsPerMinute } = assertFinished(measured, { words, targetWpm, targets });
    renameSync(temporary, destination);
    const bytes = readFileSync(destination);
    if (sha256(readFileSync(raw)) !== rawHash) throw new Error(`${essay.slug}: raw take changed during finishing.`);
    Object.assign(essay, {
      audioFile: finalName, durationSeconds: round(measured.durationSeconds, 3), sha256: sha256(bytes),
      postProcessing: {
        sourceAudioFile: rawName, sourceSha256: rawHash,
        filter: `per chunk atempo=${tempos.join('|')}, concat, adelay=${head}, apad=${targets.tailSilenceSeconds}s, volume=${gain}dB; libmp3lame 192k CBR mono 44.1 kHz`,
        finalLinearGainDb: gain,
        integratedLUFS: round(measured.integratedLUFS, 1), truePeakDBFS: round(measured.truePeakDBFS, 1),
        samplePeakDb: round(measured.samplePeakDb, 1), meanVolumeDb: round(measured.meanVolumeDb, 1),
        bitRate: measured.bitRate, constantBitRate: measured.constantBitRate,
        channels: measured.channels, sampleRate: measured.sampleRate,
        pitchCorrection: false, timeStretch: true,
        timeStretchDetail: {
          targetWordsPerMinute: targetWpm, words,
          rawWordsPerMinuteByChunk: plan.map((chunk) => round(chunk.rawWpm, 1)), tempoByChunk: tempos,
          finishedWordsPerMinute: round(wordsPerMinute, 1),
          why: 'Eleven v3 does not apply the speed setting; pace is set in finishing.',
        },
        headSilenceSeconds: targets.headSilenceSeconds, tailSilenceSeconds: targets.tailSilenceSeconds,
        finishedAt: new Date().toISOString(),
      },
    });
    return essay;
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(temporary, { force: true });
  }
}

export function finishReview({ directory = REVIEW_DIR, targetWpm = TARGET_WORDS_PER_MINUTE } = {}) {
  if (!Number.isFinite(targetWpm) || targetWpm < 100 || targetWpm > 200) throw new Error('--wpm must be between 100 and 200.');
  const manifest = readManifest(directory);
  const pending = manifest.essays.filter((essay) => essay.audioFile?.endsWith('-raw.mp3'));
  if (!pending.length) throw new Error('No raw takes to finish in this review.');
  for (const essay of pending) {
    if (essay.status !== 'ready-for-review' || !essay.sha256) throw new Error(`${essay.slug}: generate the raw take before finishing.`);
  }
  const finished = [];
  for (const essay of pending) {
    finishEssay(essay, { directory, targetWpm });
    // Write after each essay so a later failure keeps earlier results recorded.
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    finished.push(essay);
  }
  return finished;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { wpm: { type: 'string', default: String(TARGET_WORDS_PER_MINUTE) } } });
  try {
    for (const essay of finishReview({ targetWpm: Number(values.wpm) })) {
      const p = essay.postProcessing;
      console.log(`${essay.slug}: ${essay.audioFile}, ${p.timeStretchDetail.finishedWordsPerMinute} words a minute, mean ${p.meanVolumeDb} dB, peak ${p.truePeakDBFS} dBFS.`);
    }
    console.log('Finished recordings are ready for listening. Nothing has been approved or published.');
  } catch (error) {
    console.error(`[finish-listen] FAIL: ${error.message}`);
    process.exitCode = 1;
  }
}
