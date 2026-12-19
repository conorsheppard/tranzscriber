import { Api, type ServiceStatus, newContentKey, newTranscriptIdentity } from "@tranzscriber/client";
import { useEffect, useRef, useState } from "react";
import { explain, formatBytes } from "./messages.ts";
import { jobs } from "./store.ts";

const api = new Api("");

/** Read the recording's length from its metadata, if the browser can. Never blocks submission. */
function audioDuration(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    const finish = (value: number | undefined) => { URL.revokeObjectURL(url); resolve(value); };
    audio.preload = "metadata";
    audio.onloadedmetadata = () => finish(Number.isFinite(audio.duration) ? audio.duration : undefined);
    audio.onerror = () => finish(undefined);
    setTimeout(() => finish(undefined), 3000);
    audio.src = url;
  });
}

export function Home({ onCreated }: { onCreated: (jobId: string, file: File) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current?.focus(), []);

  // The service is asked for its state only once a file is chosen: viewing the page costs no API request.
  async function choose(chosen: File | null) {
    setFile(chosen);
    setError(null);
    if (!chosen) return;
    try {
      const s = await api.status();
      setStatus(s);
      if (chosen.size > s.limits.max_file_bytes) {
        setError(`This file is ${formatBytes(chosen.size)}. The limit is ${formatBytes(s.limits.max_file_bytes)}. Converting it to MP3 or M4A usually makes it small enough.`);
      }
    } catch (err) {
      setError(explain(err));
    }
  }

  async function submit() {
    if (!file || !status) return;
    setBusy(true);
    setError(null);
    try {
      const link = await newTranscriptIdentity();
      const content = await newContentKey(status.audio_recipients);
      const job = await api.createJob(
        {
          source_bytes: file.size,
          duration_s: await audioDuration(file),
          key_envelope: content.envelope,
          transcript_recipient: link.recipient,
          access_token: link.accessToken,
        },
        crypto.randomUUID(),
      );
      // Saved before the upload starts, so a reload at any later point can resume it.
      await jobs.put({
        jobId: job.id,
        identity: link.identity,
        contentKey: content.key,
        file: { name: file.name, size: file.size, lastModified: file.lastModified },
        uploaded: false,
        createdAt: Date.now(),
      });
      onCreated(job.id, file);
    } catch (err) {
      setError(explain(err));
      setBusy(false);
    }
  }

  const tooBig = !!file && !!status && file.size > status.limits.max_file_bytes;

  return (
    <section aria-labelledby="home-title">
      <h1 id="home-title" tabIndex={-1} ref={heading}>Transcribe an audio file</h1>
      <p>Choose a recording in English. It is encrypted on your device before it is uploaded, and only you can read the transcript.</p>

      <label htmlFor="file" className="file-label">Audio file</label>
      <input id="file" type="file" accept="audio/*,video/mp4,.mp3,.m4a,.wav,.flac,.ogg,.opus,.webm"
        disabled={busy} onChange={(e) => void choose(e.target.files?.[0] ?? null)} aria-describedby="file-help" />
      <p id="file-help" className="hint">MP3, M4A, WAV, FLAC, OGG or WebM.</p>

      <div role="status" aria-live="polite">
        {file && status && !tooBig && (
          <p>
            {file.name} ({formatBytes(file.size)}).{" "}
            {status.worker_online
              ? "The service is ready."
              : "The transcription worker is offline right now. You can still upload; your file will wait in the queue until it is back."}
          </p>
        )}
      </div>
      {error && <p role="alert" className="error">{error}</p>}

      <button type="button" onClick={() => void submit()} disabled={!file || !status || tooBig || busy}>
        {busy ? "Preparing…" : "Encrypt and upload"}
      </button>
    </section>
  );
}
