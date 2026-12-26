package dev.tranzscriber.worker;

import com.exceptionfactory.jagged.framework.stream.StandardDecryptingChannelFactory;
import com.exceptionfactory.jagged.framework.stream.StandardEncryptingChannelFactory;
import com.exceptionfactory.jagged.x25519.X25519KeyPairGenerator;
import com.exceptionfactory.jagged.x25519.X25519RecipientStanzaReaderFactory;
import com.exceptionfactory.jagged.x25519.X25519RecipientStanzaWriterFactory;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.channels.Channels;
import java.security.KeyPair;
import java.util.Base64;
import java.util.List;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** What the browser does, for tests: the reference encryptor and age helpers. */
final class TestCrypto {
    record AgeKey(String identity, String recipient) {}

    static AgeKey newAgeKey() throws Exception {
        KeyPair pair = new X25519KeyPairGenerator().generateKeyPair();
        return new AgeKey(pair.getPrivate().toString(), pair.getPublic().toString());
    }

    static byte[] encryptParts(byte[] plain, byte[] key, String jobId, int partBytes) throws Exception {
        int count = Math.max(1, (plain.length + partBytes - 1) / partBytes);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (int n = 1; n <= count; n++) {
            int from = (n - 1) * partBytes;
            int to = Math.min(plain.length, n * partBytes);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, Crypto.nonce(n)));
            cipher.updateAAD(Crypto.aad(jobId, n, count));
            out.write(cipher.doFinal(plain, from, to - from));
        }
        return out.toByteArray();
    }

    static String envelope(byte[] key, String recipient) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (var channel = new StandardEncryptingChannelFactory().newEncryptingChannel(
                Channels.newChannel(out), List.of(X25519RecipientStanzaWriterFactory.newRecipientStanzaWriter(recipient)))) {
            channel.write(ByteBuffer.wrap(key));
        }
        return Base64.getEncoder().encodeToString(out.toByteArray());
    }

    static byte[] ageDecrypt(byte[] sealed, String identity) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (var channel = new StandardDecryptingChannelFactory().newDecryptingChannel(
                Channels.newChannel(new ByteArrayInputStream(sealed)),
                List.of(X25519RecipientStanzaReaderFactory.newRecipientStanzaReader(identity)))) {
            ByteBuffer buffer = ByteBuffer.allocate(4096);
            while (channel.read(buffer) != -1) {
                buffer.flip();
                out.write(buffer.array(), 0, buffer.limit());
                buffer.clear();
            }
        }
        return out.toByteArray();
    }

    private TestCrypto() {}
}
