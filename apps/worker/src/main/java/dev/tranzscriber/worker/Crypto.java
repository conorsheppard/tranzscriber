package dev.tranzscriber.worker;

import com.exceptionfactory.jagged.RecipientStanzaReader;
import com.exceptionfactory.jagged.RecipientStanzaWriter;
import com.exceptionfactory.jagged.framework.stream.StandardDecryptingChannelFactory;
import com.exceptionfactory.jagged.framework.stream.StandardEncryptingChannelFactory;
import com.exceptionfactory.jagged.x25519.X25519RecipientStanzaReaderFactory;
import com.exceptionfactory.jagged.x25519.X25519RecipientStanzaWriterFactory;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.Channels;
import java.nio.channels.ReadableByteChannel;
import java.nio.channels.WritableByteChannel;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Audio decryption and transcript sealing. The format is specified in docs/crypto-format.md. */
public final class Crypto {
    public static final int TAG_BYTES = 16;

    /** The upload is not what the browser encrypted: tampered, truncated, reordered or wrongly keyed. */
    public static class DecryptionException extends Exception {
        public DecryptionException(String message) {
            super(message);
        }
    }

    private Crypto() {}

    /** Recover the job's content key from its age envelope, trying each of the pool's private keys. */
    public static byte[] unwrapContentKey(String envelopeBase64, List<String> identities) throws DecryptionException {
        try {
            String normal = envelopeBase64.replace('-', '+').replace('_', '/');
            byte[] envelope = Base64.getDecoder().decode(normal);
            List<RecipientStanzaReader> readers = new ArrayList<>();
            for (String identity : identities) {
                readers.add(X25519RecipientStanzaReaderFactory.newRecipientStanzaReader(identity));
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream(32);
            try (ReadableByteChannel in = new StandardDecryptingChannelFactory()
                    .newDecryptingChannel(Channels.newChannel(new ByteArrayInputStream(envelope)), readers)) {
                ByteBuffer buffer = ByteBuffer.allocate(64);
                while (in.read(buffer) != -1) {
                    buffer.flip();
                    out.write(buffer.array(), 0, buffer.limit());
                    buffer.clear();
                }
            }
            byte[] key = out.toByteArray();
            if (key.length != 32) throw new DecryptionException("content key has the wrong length");
            return key;
        } catch (GeneralSecurityException | IOException | IllegalArgumentException e) {
            throw new DecryptionException("key envelope cannot be opened with this pool's keys");
        }
    }

    /**
     * Decrypt the stored object part by part, writing plaintext to {@code out}.
     *
     * Each part is authenticated before any of its plaintext is written, and the stream must
     * contain exactly the declared parts, so the consumer never receives unauthenticated or
     * silently truncated audio.
     */
    public static void decryptParts(InputStream in, OutputStream out, byte[] key, Job job)
            throws IOException, DecryptionException {
        SecretKeySpec aes = new SecretKeySpec(key, "AES");
        for (int n = 1; n <= job.partCount(); n++) {
            long plain = n < job.partCount() ? job.partBytes() : job.sourceBytes() - job.partBytes() * (job.partCount() - 1);
            int sealedLength = Math.toIntExact(plain + TAG_BYTES);
            byte[] sealed = in.readNBytes(sealedLength);
            if (sealed.length != sealedLength) {
                throw new DecryptionException("upload is truncated: part " + n + " of " + job.partCount() + " is incomplete");
            }
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, aes, new GCMParameterSpec(TAG_BYTES * 8, nonce(n)));
                cipher.updateAAD(aad(job.id(), n, job.partCount()));
                out.write(cipher.doFinal(sealed));
            } catch (AEADBadTagException e) {
                throw new DecryptionException("part " + n + " failed authentication");
            } catch (GeneralSecurityException e) {
                throw new IllegalStateException(e); // the JDK lacks AES-GCM: a broken runtime, not a bad upload
            }
        }
        if (in.read() != -1) throw new DecryptionException("upload has trailing bytes");
    }

    /** Encrypt the transcript so that only the uploader's browser can read it. */
    public static byte[] sealTranscript(String text, String recipient) {
        try {
            RecipientStanzaWriter writer = X25519RecipientStanzaWriterFactory.newRecipientStanzaWriter(recipient);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (WritableByteChannel channel = new StandardEncryptingChannelFactory()
                    .newEncryptingChannel(Channels.newChannel(out), List.of(writer))) {
                ByteBuffer buffer = ByteBuffer.wrap(text.getBytes(StandardCharsets.UTF_8));
                while (buffer.hasRemaining()) channel.write(buffer);
            }
            return out.toByteArray();
        } catch (GeneralSecurityException | IOException e) {
            throw new IllegalArgumentException("cannot seal to recipient", e);
        }
    }

    /** Eight zero bytes, then the part number as a 4-byte big-endian integer. */
    static byte[] nonce(int partNumber) {
        return ByteBuffer.allocate(12).putInt(8, partNumber).array();
    }

    static byte[] aad(String jobId, int partNumber, int partCount) {
        return ("tz1|" + jobId + "|" + partNumber + "|" + partCount).getBytes(StandardCharsets.UTF_8);
    }
}
