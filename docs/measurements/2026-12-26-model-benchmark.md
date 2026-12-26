# Speech model benchmark: tiny.en against base.en

**Date:** 2026-12-26. **Question:** is `tiny.en` good enough to replace `base.en` as the default?
**Answer:** no. `base.en` stays. Reproduce with `bench/run`.

## Result

| Model | Word error rate, clean speech | Word error rate, harder speech | Both | Speed | Peak memory |
|---|---|---|---|---|---|
| base.en | 3.5% (2.8–4.1) | 7.7% (6.2–10.0) | 5.4% (4.4–6.6) | 5.6× real time | 564 MB |
| tiny.en | 4.8% (3.7–5.6) | 9.8% (8.1–12.6) | 7.1% (5.9–8.5) | 9.4× real time | 461 MB |

Brackets are 95% intervals. "5.6× real time" means an hour of audio takes about 11 minutes.

- **Accuracy.** tiny.en makes about 30% more errors: 1.7 points more overall (interval 1.3 to 2.1,
  measured on the same chapters, so the interval excludes "no difference"). It was worse on 26 of 30 chapters.
- **Speed.** Both pass the requirement of 4× real time on two cores. tiny.en is 1.7 times faster.
- **Memory.** tiny.en saves about 100 MB. Most of the memory is the audio, not the model (see below).
- **No speech.** Both returned nothing for silence, noise and tones, with voice detection on.

**Decision rule** (set before the run): keep base.en unless tiny.en's error rate is within base.en's
interval. It is not, and base.en is fast enough, so the extra speed buys nothing the service needs.

## What was measured

- **Audio:** LibriSpeech `test-clean` and `test-other` (public, CC BY 4.0): people reading books aloud.
  Every sixth chapter of each set, each chapter joined into one recording of 1.5 to 10 minutes:
  30 recordings, 115 minutes, 18,625 words. The archives are pinned by checksum in `bench/datasets.sha256`.
- **Engine:** whisper.cpp v1.9.6 with the worker's own flags (2 threads, Silero voice detection),
  in the worker's image, limited to 2 CPUs.
- **Machine:** Intel Core i7-1068NG7 (x86-64) under Docker Desktop. The service's node will be ARM;
  **speed must be measured again there** (milestone 4). Accuracy does not depend on the CPU.
- **Scoring:** word error rate is the number of word substitutions, deletions and insertions needed to
  turn the transcript into the reference, divided by the reference's length. Both texts are first reduced
  to lower-case words without punctuation, with numbers and a few abbreviations spelled out.
- **Intervals:** bootstrap over chapters (5,000 resamples, fixed seed).

## Limits of this benchmark

- **Read speech only.** Audiobooks are the easy case. Conversation, meetings, phone audio, strong
  accents, background noise and several people talking at once are all harder, and small models
  degrade faster on them than large ones. Expect clearly higher error rates on such audio.
  No public conversational set is included yet.
- **Familiar data.** These test sets are widely used; the models may do better on them than on
  unseen audio of the same kind.
- **A simple text normaliser.** Published Whisper figures use a more elaborate one, so these
  numbers are not directly comparable with them. Both models here are scored identically.
- **30 recordings** is enough to separate these two models, not to rank close ones.

## A defect this benchmark found

The first run gave error rates near 16% for both models, three times what they are known to score.
Per-chapter results showed why: transcripts were accurate but had whole passages missing (219 of
498 words in one chapter).

- **Cause:** whisper.cpp's `-nt` flag ("no timestamps"), used to get plain text. It does not only
  change printing: the model then decodes without timestamp tokens and often stops early inside a
  30-second window, and the rest of that window is skipped.
- **Fix:** the worker reads whisper.cpp's text output file (`-otxt`) and no longer passes `-nt`.
- **Why the tests missed it:** the only speech sample was 11 seconds long. The end-to-end tests now
  also send the 3.5-minute chapter that showed the problem and require its full length back.

Lesson: a "contains the expected phrase" check proves the path works, not that the output is complete.

## Memory for the longest accepted recording

A 65-minute recording (the invited tier's limit), base.en, 2 CPUs:

| | |
|---|---|
| Time | 12.1 minutes (5.4× real time) |
| whisper.cpp peak memory | 983 MB |
| Decoded audio in the work volume | 125 MB |
| Worker JVM (idle / after decrypting a 29 MB upload) | 142 MB / 260 MB |

- whisper.cpp's memory grows with the recording's length (564 MB at 10 minutes, 983 MB at 65):
  it holds the whole recording in memory as samples, again after voice detection, and as a spectrogram.
  The model itself is about 150 MB of that.
- With 1.2 GB available to whisper.cpp and the audio (what a 1.5 GiB pod leaves), the run did not
  fail; it slowed to about 3× real time because the kernel kept evicting and re-reading pages.
  **A memory limit that is slightly too low shows up as slowness, not as a crash.**
- The pod's limit is therefore 2 GiB. On the planned node this leaves room on 4 GB with K3s
  (about 1.2 GB) but not much; 6 GB is comfortable. To be decided from measurement on the node.
- If memory ever has to come down, the lever is splitting long recordings at silences and
  transcribing the pieces in turn, not a smaller model.

