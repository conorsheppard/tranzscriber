package dev.tranzscriber.worker.engine;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.DigestInputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * A stand-in engine for tests of everything around speech recognition.
 *
 * Its output is a fingerprint of the decrypted audio: if the SHA-256 matches the file the
 * user chose, the audio was encrypted, stored, fetched and decrypted intact.
 */
public class FakeEngine implements Engine {
    private final long delayMs;

    public FakeEngine() {
        this(0);
    }

    /** @param delayMs pretend to work for this long, so tests can exercise heartbeats and shutdown */
    public FakeEngine(long delayMs) {
        this.delayMs = delayMs;
    }

    @Override
    public String name() {
        return "fake";
    }

    @Override
    public Result transcribe(Path audio, Context context) throws IOException, InterruptedException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
        try (InputStream in = new DigestInputStream(Files.newInputStream(audio), digest)) {
            in.transferTo(java.io.OutputStream.nullOutputStream());
        }
        if (delayMs > 0) Thread.sleep(delayMs);
        String text = "This is a placeholder transcript from the fake engine.\n\n"
                + "Audio received: " + Files.size(audio) + " bytes\n"
                + "SHA-256: " + HexFormat.of().formatHex(digest.digest()) + "\n";
        return new Result(text, null);
    }
}
