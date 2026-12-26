package dev.tranzscriber.worker;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

/** A claimed job, as the control plane describes it. Unknown fields are ignored so the protocol can grow. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record Job(
        String id,
        long epoch,
        @JsonProperty("source_bytes") long sourceBytes,
        @JsonProperty("part_count") int partCount,
        @JsonProperty("part_bytes") long partBytes,
        @JsonProperty("key_envelope") String keyEnvelope,
        @JsonProperty("transcript_recipient") String transcriptRecipient,
        @JsonProperty("max_duration_s") int maxDurationS,
        @JsonProperty("attempt_deadline_at") long attemptDeadlineAt) {}
