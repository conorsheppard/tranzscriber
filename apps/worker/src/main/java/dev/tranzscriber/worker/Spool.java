package dev.tranzscriber.worker;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;
import java.util.stream.Stream;

/**
 * Finished, sealed transcripts that have not been accepted by the control plane yet.
 *
 * A result is written here before it is submitted and removed once the control plane has
 * answered. If the control plane is unreachable when a job finishes, up to an hour of
 * computation waits here instead of being lost, and is sent on the next attempt. The
 * contents are ciphertext only the uploader can read.
 */
public class Spool {
    private static final String SUFFIX = ".age";

    private final Path dir;

    public Spool(Path dir) throws IOException {
        this.dir = Files.createDirectories(dir);
    }

    public void put(String jobId, byte[] sealed) throws IOException {
        Path tmp = dir.resolve(jobId + ".tmp");
        Files.write(tmp, sealed);
        // Atomic rename: a crash never leaves a half-written result that looks complete.
        Files.move(tmp, dir.resolve(jobId + SUFFIX), StandardCopyOption.ATOMIC_MOVE);
    }

    public byte[] get(String jobId) throws IOException {
        return Files.readAllBytes(dir.resolve(jobId + SUFFIX));
    }

    public void remove(String jobId) throws IOException {
        Files.deleteIfExists(dir.resolve(jobId + SUFFIX));
    }

    public List<String> pending() throws IOException {
        try (Stream<Path> files = Files.list(dir)) {
            return files.map(p -> p.getFileName().toString())
                    .filter(n -> n.endsWith(SUFFIX))
                    .map(n -> n.substring(0, n.length() - SUFFIX.length()))
                    .sorted()
                    .toList();
        }
    }
}
