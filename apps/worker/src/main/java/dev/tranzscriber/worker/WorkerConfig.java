package dev.tranzscriber.worker;

import io.smallrye.config.ConfigMapping;
import io.smallrye.config.WithDefault;
import java.nio.file.Path;

/** Typed view of the tz.* configuration. Quarkus fails at start-up if a required value is missing. */
@ConfigMapping(prefix = "tz")
public interface WorkerConfig {
    String apiUrl();

    Path tokenFile();

    Path identityFile();

    String engine();

    /** Whisper model name, e.g. base.en or tiny.en. The file is {modelsDir}/ggml-{model}.bin. */
    String model();

    Path modelsDir();

    int threads();

    Path workDir();

    Path spoolDir();

    int maxDurationS();

    /** False in tests, so the polling loop does not start with the application. */
    @WithDefault("true")
    boolean autostart();
}
