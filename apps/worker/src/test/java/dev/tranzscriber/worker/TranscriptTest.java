package dev.tranzscriber.worker;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.tranzscriber.worker.engine.Transcript;
import org.junit.jupiter.api.Test;

class TranscriptTest {
    @Test
    void joinsSegmentsIntoRunningText() {
        assertEquals("And so my fellow Americans, ask not. Ask what you can do.",
                Transcript.format("\n And so my fellow Americans,\n ask not.\n\n Ask what you can do.\n"));
    }

    @Test
    void emptyOrBlankOutputIsEmpty() {
        assertEquals("", Transcript.format(""));
        assertEquals("", Transcript.format("\n  \n\n"));
    }

    @Test
    void breaksParagraphsAtSentenceEnds() {
        String raw = (" This is a sentence that goes on for a while.\n").repeat(40);
        String[] paragraphs = Transcript.format(raw).split("\n\n");
        assertTrue(paragraphs.length > 1);
        for (String p : paragraphs) {
            assertTrue(p.endsWith("."));
            assertTrue(p.length() < 700);
        }
    }
}
