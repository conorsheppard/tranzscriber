package dev.tranzscriber.worker.engine;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Instant;

/** A speech engine turns a decrypted audio file into plain text. */
public interface Engine {
    String name();

    /**
     * @param audio decrypted upload, in whatever format the user sent
     * @throws InputException the file itself cannot be transcribed; retrying will not help
     * @throws IOException anything else; counts as a failed attempt
     * @throws InterruptedException the job was cancelled; children must already be stopped
     */
    Result transcribe(Path audio, Context context) throws InputException, IOException, InterruptedException;

    /** Run once at start-up: throws if the engine cannot work in this environment. */
    default void selfTest() throws Exception {}

    record Result(String text, Integer durationS) {}

    /** What the engine may know about the job, and how it reports back. Deliberately not the Job itself. */
    interface Context {
        int maxDurationS();

        /** The attempt must be finished by this time; the engine stops its work when it passes. */
        Instant deadline();

        void duration(int seconds);

        void progress(double fraction);
    }

    /** The audio cannot be transcribed. The code is shown to the user as a specific message. */
    class InputException extends Exception {
        private final String code;

        public InputException(String code) {
            super(code);
            this.code = code;
        }

        public String code() {
            return code;
        }
    }
}
