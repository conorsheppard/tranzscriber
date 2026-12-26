package dev.tranzscriber.worker.engine;

/** Turns whisper.cpp's one-segment-per-line output into readable paragraphs. */
public final class Transcript {
    private static final int PARAGRAPH_CHARS = 600;

    private Transcript() {}

    /**
     * Segments are joined into running text. A paragraph ends at the first sentence end
     * after about 600 characters; the engine gives no better signal without timestamps.
     */
    public static String format(String raw) {
        StringBuilder out = new StringBuilder();
        int paragraph = 0;
        for (String line : raw.split("\n")) {
            String segment = line.strip();
            if (segment.isEmpty()) continue;
            if (paragraph > 0) out.append(' ');
            out.append(segment);
            paragraph += segment.length() + 1;
            char last = segment.charAt(segment.length() - 1);
            if (paragraph >= PARAGRAPH_CHARS && (last == '.' || last == '?' || last == '!')) {
                out.append("\n\n");
                paragraph = 0;
            }
        }
        return out.toString().strip();
    }
}
