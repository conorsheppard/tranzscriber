# Samples

`jfk.wav`: 11 seconds of John F. Kennedy's 1961 inaugural address, a public-domain recording,
copied from the whisper.cpp repository (`samples/jfk.wav`). Used by the end-to-end smoke test to check
that real speech comes back as the expected words.

`librispeech-4350-10919.webm`: 3.5 minutes (498 words) of a public-domain LibriVox reading of
"Anna Karenina", taken from the LibriSpeech corpus (test-other, speaker 4350, chapter 10919;
Panayotov et al., 2015; CC BY 4.0) and re-encoded as Opus in WebM. It spans several of the
model's 30-second windows, so the test notices if part of a recording goes missing. This is
the recording that exposed such a defect during the model benchmark.
