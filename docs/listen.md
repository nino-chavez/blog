# Listen: hear the recording before publishing it

The first two recordings are **Because I Can Is Only Half the Answer** (**5:08**) and **The Rules of the Road Still Apply** (**10:20**). After reviewing his own clone and three original narrator auditions, Nino selected **candidate 1**, saved as **Signal Dispatch - British Narrator**. This is an original designed voice, disclosed as **Original British narrator**. Both recordings use Eleven v3, native speed 1, punctuated headings and **six-three-oh** as the pronunciation of `630`; only volume was adjusted locally. Nino heard both full recordings and explicitly approved publishing them on **October 30, 2026**. Their exact approved bytes are in `public/blog/audio/`, with matching audio metadata on both essays. Earlier voice references, auditions and takes remain private.


**November 12, 2026:** Nino also approved the actual **8:20** recording of **Which Expertise Carries Forward?** and explicitly requested publication and live playback verification. It uses the same selected Original British narrator, Eleven v3 at native speed 1, with linear volume adjustment only. The essay-specific approval, exact asset and live checks are recorded in `docs/audits/2026-11-12-expertise-transfer-draft.md`.

## Standard step for new blog posts

As of November 12, 2026, new blog-post publishing includes read-aloud by default. Use **Signal Dispatch - British Narrator**, the saved original designed voice already selected by Nino. Its exact identity, Eleven v3 model and native speed 1 are owned by `DEFAULT_NARRATION` in `astro-build/scripts/listen-lib.mjs`; no private archive or repeat voice selection is needed on the other Mac.

Prepare the final draft's narration as part of the publishing assignment without asking whether to include it. Arrange review of the article and actual recording together. The existing per-recording listening approval still applies before deployment. If Nino explicitly requests text-only publication, record that exception; unsupported MDX needs a reviewed spoken adaptation, not silent omission.

Run these from `astro-build/`:

```text
npm run listen:prepare -- --slug <post-slug>
npm run listen:generate                # offline dry run with selected defaults
npm run listen:generate -- --generate   # generate the reviewed script privately
npm run listen:finish                   # set pace and loudness on the raw take
```

Repeat `--slug` to prepare a batch. Preparation accepts draft, unlisted and published posts; it never adds public audio or marks a recording approved. It refuses to overwrite an existing review. Archive that review under the repository's ignored `.artifacts/listen/` before preparing another. Generation is an authoring step, never part of a build or a public reader request.

After actual listening approval, promote only the exact finished MP3 and matching audio/source hashes. Run the audio tests and production build, merge through the normal checks, then run the live delivery checker and verify play, pause, seek and resumed playback in a dedicated headless browser. Keep the player paused afterward. The publishing checklist in `.claude/CLAUDE.md` and `DEPLOY.md` points here.

## Set up the voice once

Save the exact audition Nino selects, then read it back from ElevenLabs. Record its `voiceId`, `name`, `category` (`generated` or `cloned`), reader-facing `narrator` label and `selectedBy: Nino` in the private manifest's `voiceSelection`. The generator copies that narrator label to each completed essay; this is separate from its author. It rejects a different voice ID, name or category instead of silently changing narrators.

The selected candidate is saved from its original Voice Design preview, without cloning a performer. For a future personal clone, use one to two minutes of normal conversational speech in a quiet, furnished room, at a consistent microphone distance, and complete the voice-rights confirmation yourself. See the [official recording guidance](https://elevenlabs.io/docs/eleven-creative/voices/voice-cloning/instant-voice-cloning).

Voices stay in Nino's ElevenLabs account. Do not publish them to the voice library. The generation command accepts only the exact selected saved clone or designed voice; it never falls back to a stock narrator or another provider.

## Prepare and generate private recordings

Run commands from `astro-build`. `npm run listen:prepare -- --slug <post-slug>` extracts the selected post into `.tmp/listen-preview/` and records the selected narrator. It refuses to overwrite an existing review. Read every prepared text file before generating: URLs are removed while link text remains, headings are spoken with ending punctuation, section dividers become pauses, and `630` becomes `Six-three-oh`, as Nino specified. The standalone “Read the letter” link is omitted. The title and author are spoken first. Complex MDX fails instead of silently losing code, images or tables.

`npm run listen:generate` is the offline dry run using the selected British narrator, Eleven v3 and speed 1. Explicit `--voice-id`, `--model-id` and `--speed` options remain available for a separately authorized review; the exact selected-voice guard still applies. `--speed` works only with Multilingual v2; on Eleven v3 the generator stops if speed is not 1 and points to `listen:finish`. It reports uncached characters and sends no requests. Add `--generate` to create the private recordings after the voice is saved, its selection recorded and the scripts read. The default allowance is 18,000 text characters per invocation. The prepared review reports its uncached characters; the provider's actual credit charge remains authoritative.

The authoring command reads the existing ElevenLabs credential from 1Password in process memory, or accepts `ELEVENLABS_API_KEY` already supplied by a secret injector. It never writes credentials. `ffmpeg` and `ffprobe` are required locally. The voice is checked before generating. Output is 44.1 kHz / 128 kbps MP3, with no background music. Supported models are Eleven v3 and Multilingual v2; Eleven v3 is the standard publishing default. Multilingual v2 requires an explicit model choice. The v3 setting uses stability 0.5 and omits similarity and speaker boost controls that v3 does not support.

Speed defaults to `1`. ElevenLabs' documentation says ["Speed is not available for the Eleven v3 model"](https://elevenlabs.io/docs/eleven-creative/playground/text-to-speech), and on November 28, 2026 a v3 take requested at speed 1.15 read at 136 words a minute, the same as speed-1 takes. So on v3 the generator refuses any speed other than 1, and pace is set afterwards by `listen:finish`. Speed 1 stays in the v3 settings, so existing cache fingerprints remain valid. Multilingual v2 still applies speed within ElevenLabs' `0.7`–`1.2` range; values outside it are rejected before any request. The earlier personal-clone review used `--speed 0.92` and sparse SSML pauses with Multilingual v2. Eleven v3 rejects those scripts because it does not support SSML breaks; its current scripts use natural punctuation and paragraph boundaries. See ElevenLabs' [pacing and pause guidance](https://elevenlabs.io/docs/overview/capabilities/text-to-speech/best-practices).

### Finish the raw take

`npm run listen:finish` turns each raw take (`<slug>-british-v1-raw.mp3`) into the review file `<slug>-british-v1.mp3` beside it. It runs locally and never calls ElevenLabs. Eleven v3's pace varies from chunk to chunk inside one recording (136, 149 and 149 words a minute across one essay's three chunks), so the finisher measures each cached chunk and stretches it on its own:

- **Pace.** Each chunk's tempo is `target ÷ (chunk words ÷ chunk minutes)`, with words counted from the prepared script split by `splitScript()` and chunk order read from `cache/<slug>.concat.txt`. The target is 155 words a minute (`TARGET_WORDS_PER_MINUTE` in `scripts/finish-listen.mjs`); pass `--wpm <n>` for another. A tempo outside 0.9–1.25 stops the run and names the chunk instead of producing distorted speech. Pitch is preserved.
- **Loudness and format.** One linear gain brings the mean volume to about -22 dB while keeping peaks at or below -3 dB. Then 0.6 seconds of silence goes at the head and 2 seconds at the tail, and the result is encoded as 192 kbps constant-bit-rate mono MP3 at 44.1 kHz. If one linear gain cannot meet the loudness and peak targets together, the run stops; adding a limiter is a separate decision.
- **Checks.** Before finishing, the raw take, script and cached chunks must match their recorded hashes, and the chunks must add up to the raw take's length. After writing, the finished file is measured again, and the run fails if pace, mean volume, peak, bit rate, constant bit rate, channel count or sample rate is outside the targets.

The raw take is never changed. The manifest entry gets the new `audioFile`, `durationSeconds` and `sha256`, plus a `postProcessing` record: the source file and hash, the filter, the gain, measured loudness, peaks and format, and `timeStretchDetail` with the target pace, raw pace and tempo for each chunk, and the finished pace. `status` stays `ready-for-review`; finishing approves nothing.

The targets follow Audible's production platform, ACX. ACX sets no narration speed; its planning figure is ["about 9,300 words equals one hour of finished audio"](https://www.acx.com/mp/blog/money-talks-paying-and-getting-paid-for-your-audiobook), or 155 words a minute. Its Audio Submission Requirements (read from an archived copy of the ACX page dated May 10, 2021; the live page has moved) ask for each file between -23 dB and -18 dB RMS, peaks no higher than -3 dB, a noise floor no higher than -60 dB RMS, 192 kbps or higher constant-bit-rate 44.1 kHz MP3, mono recommended, 0.5 to 1 second of room tone at the head and 1 to 5 seconds at the tail. The same ACX page says text-to-speech recordings are not allowed, so these recordings match Audible's technical specification without qualifying as Audible audiobooks. The finisher does not measure the noise floor; the generated silence it adds is digital silence.

The three recordings approved before this step run 126 to 138 words a minute with a mean volume of -22.8, -22.9 and -23.3 dB, at the quiet edge of the range. They were finished by volume change only and stay as approved; re-finishing them would replace approved public audio and needs Nino's decision.

### Chunks and the cache

Generation is split at paragraph boundaries. A chunk is reused only when its script, voice ID, model, voice settings, neighboring text and output format match and its saved bytes pass a checksum. There are no automatic paid retries. After an uncertain network failure, inspect ElevenLabs history before rerunning. If the clone's samples change under the same voice ID, preserve the old review and prepare a new review directory before generating again; cached takes are not evidence of the revised voice.

Local review state and audio stay under `.tmp`, outside Astro's source and public directories. The manifest records source/script hashes, settings, durations and audio hashes; chunk receipts record request IDs. Keep this review directory until the recording is approved and promoted; removing it loses the local recordings and cache.

Before removing a completed release worktree, retain its private review directory in the main repository's ignored `.artifacts/listen/<release-date>/` archive. The first release uses `.artifacts/listen/2026-10-30/`. Only approved finished MP3s belong in Git; source recordings, voice receipts, alternate takes and private transcripts stay in that local archive.

Keep previously shared MP3 paths unchanged when revising. Archive the prior manifest and assign new `audioFile` names before generation; the generator writes to those destinations. The British narrator files end in `-british-v1.mp3`, while their unprocessed takes end in `-british-v1-raw.mp3`. Earlier files remain unchanged. Do not rerun generation against the finished manifest without first assigning new raw-output names. `listen:finish` reuses the unprocessed recording and its cached chunks without another ElevenLabs generation, and refuses to overwrite an existing finished file. Each essay's `postProcessing` record and `.tmp/listen-preview/british-v1-review.json` retain source/final hashes, finishing settings and measured levels. Earlier review receipts remain alongside them.

## Listen locally

Run `npm run build`, then `npm run listen:preview`. Open `http://127.0.0.1:4328`. For a draft, review the MP3 with its prepared text script; the essay-preview link needs a published article in the local build. The listening room shows the selected recordings when available and links to each essay with the same player used by the public article. It binds only to loopback, sends no-store and noindex headers, and is not an Astro route. Public builds cannot include it.

The public player appears below the byline. Native controls support play, pause and seeking without JavaScript; the browser may also offer playback speed. A small enhancement makes Space work consistently when the player has focus and explains playback failures. Nothing autoplays or preloads before playback. A download link remains available as an explicitly fallible recovery action after an error, and the essay below supplies the transcript. The visible label identifies AI narration and the selected narrator, without implying that the author recorded a designed voice.

Production playback uses the dedicated `/blog/listen/*` runtime route; the approved files and download links remain under `/blog/audio/*`. Astro gives static files priority over endpoints at the same URL, so the player needs a separate delivery path. Cloudflare Pages' static file server [returns full files for range requests](https://developers.cloudflare.com/pages/configuration/serving-pages/#behavior), which prevented seeking during the first live check. The route stores the complete approved asset through Cloudflare's [Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/#match), then lets that API serve the requested bytes. The initial cache fill is awaited, so the first seek works too. If caching is unavailable, playback falls back to the complete file without advertising seeking. The files stay in the existing deployment; no separate storage service or credential is required.

The listening room checks the current essay, built transcript and audio fingerprints. Changed text, an old build or replaced audio must be reconciled before listening. Check pronunciation, pace, paragraph joins and the ending of each actual recording. Pay particular attention to six-three-oh, LeagueApps, Hume Logan and the names cited in the second essay. Browser tests use an explicitly labelled test tone and do not establish voice quality. Nino must hear each actual recording before its publication.

## Approval is a separate step

The first pair has Nino's listening and publication approval. For every future recording or revision, obtain approval of the actual audio before deployment. After approval, copy only the approved MP3s into `astro-build/public/blog/audio/`, using a filename that includes a short audio hash, and add each essay's `audio` frontmatter:

- `status: approved`
- `src: /blog/audio/<slug>-<short-hash>.mp3`
- `durationSeconds` and `narrator`
- `sha256` of the exact approved MP3
- `sourceSha256` from the reviewed manifest

`npm run build` rejects orphan files, unapproved/draft/unlisted owners, missing files, changed audio bytes and essays changed since recording. That check also generates the private build manifest `.tmp/listen-assets.json`, containing only approved asset paths and their verified byte counts. The runtime uses those counts to stream correct lengths without loading an MP3 into memory. Approval cannot be inferred from generation success. The JSON indexes, feeds and search receive no draft recording metadata. Content and recording approval remain separate from LinkedIn distribution.

## Verification

`npm run test:listen` checks the approval boundary, stale recordings, paths, script preparation and player escaping. It also builds short ffmpeg tones in a temporary directory to check the finisher's tempo math, its out-of-range refusal, the manifest update and each post-write check; those tests are skipped with a warning when ffmpeg is not installed. It also exercises the audio handler in Cloudflare's local runtime: cold and warm range requests, HEAD, conditional requests, missing files and cache failure. The build runs the public-audio check before Astro starts. `scripts/check-listen-player.mjs` accepts an installed Playwright package path, following the existing design runner's convention. It creates a quiet test tone in `.tmp`, then checks Chromium and WebKit at desktop, 390px and 320px widths, keyboard playback, seeking, missing-audio behavior, range requests and no-JavaScript markup. It never calls ElevenLabs.

After deployment, run `npm run listen:check-live` from `astro-build`. It checks each approved article, exact recording bytes, HEAD and start/middle/suffix range responses against the public site. To check a local Cloudflare build, pass its origin with `npm run listen:check-live -- http://127.0.0.1:4330`. Also play, pause, seek and resume the newly published recording in a dedicated headless browser. A hidden shared tab can defer loading; use the project's headless browser tooling rather than bringing an operator tab to the foreground. A local preview passing its own range checks does not establish that the production host supports seeking.

Current evidence and any remaining review findings are recorded in `docs/design/listen-review.md`.
