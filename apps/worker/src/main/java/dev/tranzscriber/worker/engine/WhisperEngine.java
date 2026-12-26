package dev.tranzscriber.worker.engine;

import java.io.BufferedReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Speech recognition with whisper.cpp, run as child processes.
 *
 * Three steps, each a separate process: ffprobe identifies the file, ffmpeg decodes it to
 * the 16 kHz mono WAV that Whisper expects, whisper-cli transcribes that.
 *
 * Why processes and not a library loaded into the JVM: these programs parse untrusted
 * input in C and C++. If one crashes or leaks, the JVM, which holds the job's lease and
 * its heartbeat, is unaffected and reports a clean failure. The children get an empty
 * environment, so they inherit no configuration or credentials.
 */
public class WhisperEngine implements Engine {
    /** Container formats accepted, by ffprobe's names. Everything else is refused before decoding. */
    private static final Set<String> FORMATS =
            Set.of("mp3", "wav", "flac", "ogg", "mov", "mp4", "m4a", "matroska", "webm", "aac");

    private static final Path SELF_TEST_CLIP = Path.of("/usr/local/share/tranzscriber/selftest.wav");

    private static final Pattern PROGRESS = Pattern.compile("progress\\s*=\\s*(\\d+)%");

    private final Path model;
    private final Path vadModel;
    private final int threads;
    private final Path workDir;
    private final String modelName;

    public WhisperEngine(Path modelsDir, String modelName, int threads, Path workDir) {
        this.modelName = modelName;
        this.model = modelsDir.resolve("ggml-" + modelName + ".bin");
        this.vadModel = modelsDir.resolve("ggml-silero-vad.bin");
        this.threads = threads;
        this.workDir = workDir;
    }

    @Override
    public String name() {
        return "whisper.cpp/" + modelName;
    }

    /**
     * Transcribe a short clip shipped in the image. This exercises the whole chain (probe,
     * decode, voice detection, model) on this machine's CPU before any job is claimed, so a
     * broken image or an unsupported CPU fails the start-up probe, not a user's job.
     */
    @Override
    public void selfTest() throws Exception {
        if (!Files.isReadable(model)) throw new IllegalStateException("model file missing: " + model);
        if (!Files.isReadable(vadModel)) throw new IllegalStateException("voice detection model missing: " + vadModel);
        Path clip = workDir.resolve("selftest.src");
        Files.copy(SELF_TEST_CLIP, clip, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        Instant deadline = Instant.now().plusSeconds(120);
        Result result = transcribe(clip, new Context() {
            @Override
            public int maxDurationS() {
                return 60;
            }

            @Override
            public Instant deadline() {
                return deadline;
            }

            @Override
            public void duration(int seconds) {}

            @Override
            public void progress(double fraction) {}
        });
        if (!result.text().toLowerCase().contains("country")) {
            throw new IllegalStateException("self-test clip was not transcribed as expected");
        }
    }

    @Override
    public Result transcribe(Path audio, Context context) throws InputException, IOException, InterruptedException {
        int duration = probe(audio, context);
        context.duration(duration);

        Path wav = workDir.resolve(audio.getFileName() + ".wav");
        Path outBase = workDir.resolve(audio.getFileName() + ".out");
        Path outText = workDir.resolve(audio.getFileName() + ".out.txt");
        try {
            // -vn -sn -dn: audio only. -map 0:a:0: the first audio stream, nothing else.
            Output decoded = run(
                    List.of("ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
                            "-protocol_whitelist", "file", "-i", audio.toString(),
                            "-vn", "-sn", "-dn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
                            "-f", "wav", "-y", wav.toString()),
                    context.deadline(), null);
            if (decoded.exit != 0) throw new InputException("undecodable");
            Files.deleteIfExists(audio); // the compressed original is no longer needed: free its memory

            // --vad: skip stretches without speech. Whisper invents text for silence and noise otherwise.
            // -otxt -of: write the plain text to a file. -pp: report progress on stderr.
            //
            // Do NOT add -nt ("no timestamps") to get clean output. It does more than change
            // the printing: the model then decodes without timestamp tokens and often stops
            // early in a 30-second window, silently dropping the rest of it. Measured on a
            // 3.5-minute test recording: 219 words with -nt, 500 without (498 spoken).
            Output result = run(
                    List.of("whisper-cli", "-m", model.toString(), "-t", String.valueOf(threads), "-l", "en",
                            "--vad", "-vm", vadModel.toString(), "-pp", "-otxt", "-of", outBase.toString(),
                            "-f", wav.toString()),
                    context.deadline(),
                    line -> {
                        Matcher m = PROGRESS.matcher(line);
                        // With voice detection on, whisper.cpp can report more than 100%.
                        if (m.find()) context.progress(Math.min(0.99, Integer.parseInt(m.group(1)) / 100.0));
                    });
            if (result.exit != 0) throw new IOException("whisper-cli exited with " + result.exit);

            String text = Files.exists(outText) ? Transcript.format(Files.readString(outText)) : "";
            if (text.isEmpty()) throw new InputException("no_speech");
            return new Result(text, duration);
        } finally {
            Files.deleteIfExists(wav);
            Files.deleteIfExists(outText);
        }
    }

    /**
     * Identify the container and length without decoding. Refuses what is not on the allow-list.
     *
     * "-protocol_whitelist file" (here and for ffmpeg): some media formats can name other
     * files or network addresses to read from. The decoder may open local files only, and
     * playlist-like formats that would use this are not on the allow-list in the first place.
     */
    private int probe(Path audio, Context context) throws InputException, IOException, InterruptedException {
        Output out = run(
                List.of("ffprobe", "-v", "error", "-protocol_whitelist", "file",
                        "-show_entries", "format=format_name,duration",
                        "-of", "default=noprint_wrappers=1", audio.toString()),
                context.deadline(), null);
        if (out.exit != 0) throw new InputException("unsupported_format");
        String format = null;
        double duration = -1;
        for (String line : out.stdout.split("\n")) {
            if (line.startsWith("format_name=")) format = line.substring(12).trim();
            if (line.startsWith("duration=")) {
                try {
                    duration = Double.parseDouble(line.substring(9).trim());
                } catch (NumberFormatException ignored) {
                    // "N/A": some streams do not declare a length
                }
            }
        }
        boolean allowed = format != null && List.of(format.split(",")).stream().anyMatch(FORMATS::contains);
        if (!allowed) throw new InputException("unsupported_format");
        if (duration <= 0) throw new InputException("undecodable");
        if (duration > context.maxDurationS()) throw new InputException("audio_too_long");
        return (int) Math.ceil(duration);
    }

    private record Output(int exit, String stdout) {}

    /**
     * Run a child to completion, or stop it at the deadline or on interruption.
     * stderr is consumed for progress lines only; it is never logged, because decoder
     * messages can quote metadata from the user's file.
     */
    private Output run(List<String> command, Instant deadline, Consumer<String> stderrLine)
            throws IOException, InterruptedException {
        ProcessBuilder pb = new ProcessBuilder(new ArrayList<>(command));
        pb.environment().clear();
        pb.environment().put("PATH", "/usr/local/bin:/usr/bin:/bin");
        pb.directory(workDir.toFile());
        Process process = pb.start();
        process.getOutputStream().close();

        Thread errors = Thread.ofVirtual().start(() -> {
            try (BufferedReader reader = process.errorReader(StandardCharsets.UTF_8)) {
                for (String line; (line = reader.readLine()) != null; ) {
                    if (stderrLine != null) stderrLine.accept(line);
                }
            } catch (IOException ignored) {
                // the process ended
            }
        });
        StringBuilder stdout = new StringBuilder();
        Thread output = Thread.ofVirtual().start(() -> {
            try (BufferedReader reader = process.inputReader(StandardCharsets.UTF_8)) {
                char[] buffer = new char[8192];
                for (int n; (n = reader.read(buffer)) != -1; ) stdout.append(buffer, 0, n);
            } catch (IOException ignored) {
                // the process ended
            }
        });
        try {
            long millis = Math.max(1, Duration.between(Instant.now(), deadline).toMillis());
            if (!process.waitFor(millis, TimeUnit.MILLISECONDS)) {
                throw new IOException(command.get(0) + " passed the attempt deadline");
            }
            output.join();
            errors.join();
            return new Output(process.exitValue(), stdout.toString());
        } finally {
            // Reached on timeout and on interruption too: never leave a child running.
            process.destroyForcibly();
        }
    }
}
