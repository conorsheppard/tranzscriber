package dev.tranzscriber.worker;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import dev.tranzscriber.worker.Crypto.DecryptionException;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import org.junit.jupiter.api.Test;

class CryptoTest {
    static final byte[] KEY = new byte[32];
    static final byte[] PLAIN = new byte[2500]; // three parts of 1000: 1000, 1000, 500

    static {
        for (int i = 0; i < KEY.length; i++) KEY[i] = (byte) i;
        for (int i = 0; i < PLAIN.length; i++) PLAIN[i] = (byte) (i % 251);
    }

    static Job job(String id, int count, long sourceBytes) {
        return new Job(id, 1, sourceBytes, count, 1000, "", "", 3900, 0);
    }

    static byte[] decrypt(byte[] stored, Job job) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Crypto.decryptParts(new ByteArrayInputStream(stored), out, KEY, job);
        return out.toByteArray();
    }

    @Test
    void roundTrip() throws Exception {
        byte[] stored = TestCrypto.encryptParts(PLAIN, KEY, "job-1", 1000);
        assertEquals(2500 + 3 * 16, stored.length);
        assertArrayEquals(PLAIN, decrypt(stored, job("job-1", 3, 2500)));
        byte[] one = TestCrypto.encryptParts(Arrays.copyOf(PLAIN, 1000), KEY, "job-1", 1000);
        assertArrayEquals(Arrays.copyOf(PLAIN, 1000), decrypt(one, job("job-1", 1, 1000)));
    }

    @Test
    void aFlippedBitIsRejected() throws Exception {
        byte[] stored = TestCrypto.encryptParts(PLAIN, KEY, "job-1", 1000);
        stored[1500] ^= 1;
        DecryptionException e = assertThrows(DecryptionException.class, () -> decrypt(stored, job("job-1", 3, 2500)));
        assertTrue(e.getMessage().contains("part 2"));
    }

    @Test
    void reorderedPartsAreRejected() throws Exception {
        byte[] s = TestCrypto.encryptParts(PLAIN, KEY, "job-1", 1000);
        byte[] swapped = new byte[s.length];
        System.arraycopy(s, 1016, swapped, 0, 1016);
        System.arraycopy(s, 0, swapped, 1016, 1016);
        System.arraycopy(s, 2032, swapped, 2032, s.length - 2032);
        assertThrows(DecryptionException.class, () -> decrypt(swapped, job("job-1", 3, 2500)));
    }

    @Test
    void aPartFromAnotherJobIsRejected() throws Exception {
        byte[] stored = TestCrypto.encryptParts(PLAIN, KEY, "job-2", 1000);
        assertThrows(DecryptionException.class, () -> decrypt(stored, job("job-1", 3, 2500)));
    }

    @Test
    void aDroppedLastPartIsRejectedWhateverTheJobRowSays() throws Exception {
        byte[] two = Arrays.copyOf(TestCrypto.encryptParts(PLAIN, KEY, "job-1", 1000), 2032);
        DecryptionException e = assertThrows(DecryptionException.class, () -> decrypt(two, job("job-1", 3, 2500)));
        assertTrue(e.getMessage().contains("truncated"));
        assertThrows(DecryptionException.class, () -> decrypt(two, job("job-1", 2, 2000)));
    }

    @Test
    void trailingBytesAreRejected() throws Exception {
        byte[] stored = TestCrypto.encryptParts(PLAIN, KEY, "job-1", 1000);
        byte[] longer = Arrays.copyOf(stored, stored.length + 1);
        assertThrows(DecryptionException.class, () -> decrypt(longer, job("job-1", 3, 2500)));
    }

    @Test
    void noPlaintextOfABadPartIsReleased() throws Exception {
        byte[] stored = TestCrypto.encryptParts(PLAIN, KEY, "job-1", 1000);
        stored[stored.length - 1] ^= 1; // the last part's tag
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        assertThrows(DecryptionException.class,
                () -> Crypto.decryptParts(new ByteArrayInputStream(stored), out, KEY, job("job-1", 3, 2500)));
        assertArrayEquals(Arrays.copyOf(PLAIN, 2000), out.toByteArray()); // only the authenticated parts
    }

    @Test
    void keyEnvelopeOpensWithAnyPoolKeyAndNoOther() throws Exception {
        var pool = TestCrypto.newAgeKey();
        var other = TestCrypto.newAgeKey();
        String envelope = TestCrypto.envelope(KEY, pool.recipient());
        assertArrayEquals(KEY, Crypto.unwrapContentKey(envelope, List.of(other.identity(), pool.identity()))); // rotation
        assertThrows(DecryptionException.class, () -> Crypto.unwrapContentKey(envelope, List.of(other.identity())));
        assertThrows(DecryptionException.class, () -> Crypto.unwrapContentKey("not base64!", List.of(pool.identity())));
    }

    @Test
    void sealedTranscriptIsReadableOnlyByItsRecipient() throws Exception {
        var browser = TestCrypto.newAgeKey();
        byte[] sealed = Crypto.sealTranscript("héllo wörld", browser.recipient());
        assertEquals("héllo wörld", new String(TestCrypto.ageDecrypt(sealed, browser.identity()), StandardCharsets.UTF_8));
        assertFalse(new String(sealed, StandardCharsets.ISO_8859_1).contains("llo w"));
    }

    /** The browser's tests read the same file: both sides must agree on the format byte for byte. */
    @Test
    void sharedVectors() throws Exception {
        JsonNode v = new ObjectMapper().readTree(CryptoTest.class.getResourceAsStream("/vectors.json"));
        HexFormat hex = HexFormat.of();
        Job job = new Job(v.get("job_id").asText(), 1, v.get("source_bytes").asLong(), v.get("part_count").asInt(),
                v.get("part_bytes").asLong(), "", "", 3900, 0);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Crypto.decryptParts(new ByteArrayInputStream(hex.parseHex(v.get("stored_hex").asText())), out,
                hex.parseHex(v.get("key_hex").asText()), job);
        assertEquals(v.get("plaintext_hex").asText(), hex.formatHex(out.toByteArray()));

        // A transcript sealed by another age implementation opens here, and ours opens with the same key.
        String identity = v.get("age_identity").asText();
        byte[] theirs = Base64.getDecoder().decode(v.get("age_sealed_b64").asText());
        assertEquals(v.get("age_plaintext").asText(), new String(TestCrypto.ageDecrypt(theirs, identity), StandardCharsets.UTF_8));
        byte[] ours = Crypto.sealTranscript("from java", v.get("age_recipient").asText());
        assertEquals("from java", new String(TestCrypto.ageDecrypt(ours, identity), StandardCharsets.UTF_8));
    }
}
