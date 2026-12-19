import { Api, type JobStatus, fromIdentity, openTranscript, uploadFile } from "@tranzscriber/client";
import { useEffect, useRef, useState } from "react";
import { buildLink } from "./link.ts";
import { explain, explainJobFailure } from "./messages.ts";
import { type JobRecord, jobs } from "./store.ts";

type View =
  | { kind: "loading" }
  | { kind: "no_key" }
  | { kind: "need_file"; record: JobRecord }
  | { kind: "uploading"; done: number; total: number }
  | { kind: "upload_failed"; record: JobRecord; message: string }
  | { kind: "waiting"; job: JobStatus }
  | { kind: "result"; text: string; expiresAt: number | null }
  | { kind: "ended"; message: string };

function sameFile(file: File, meta: NonNullable<JobRecord["file"]>): boolean {
  return file.name === meta.name && file.size === meta.size && file.lastModified === meta.lastModified;
}

export function JobPage({ jobId, initialFile, onDone }: { jobId: string; initialFile?: File; onDone: () => void }) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [record, setRecord] = useState<JobRecord | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);

  useEffect(() => heading.current?.focus(), []);

  async function apiFor(rec: JobRecord): Promise<Api> {
    return new Api("").withToken((await fromIdentity(rec.identity)).accessToken);
  }

  async function upload(rec: JobRecord, file: File) {
    try {
      setView({ kind: "uploading", done: 0, total: 1 });
      await uploadFile({
        api: await apiFor(rec), jobId, file, key: rec.contentKey!,
        onProgress: (p) => setView({ kind: "uploading", done: p.partsDone, total: p.partCount }),
      });
      // The content key has done its job: forget it.
      const done: JobRecord = { jobId, identity: rec.identity, uploaded: true, createdAt: rec.createdAt };
      await jobs.put(done);
      setRecord(done);
    } catch (err) {
      setView({ kind: "upload_failed", record: rec, message: explain(err) });
    }
  }

  // Load what this browser knows about the job, then upload or start watching.
  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice in development
    started.current = true;
    void (async () => {
      const rec = await jobs.get(jobId);
      if (!rec) return setView({ kind: "no_key" });
      setRecord(rec);
      if (rec.uploaded) return;
      if (initialFile) return upload(rec, initialFile);
      setView({ kind: "need_file", record: rec });
    })();
  }, [jobId]);

  // Watch the job, at the pace the server asks for.
  useEffect(() => {
    if (!record?.uploaded) return;
    let timer: number | undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const api = await apiFor(record);
        const job = await api.job(jobId);
        if (cancelled) return;
        if (job.status === "succeeded") {
          const text = await openTranscript(record.identity, await api.transcript(jobId));
          if (!cancelled) setView({ kind: "result", text, expiresAt: job.expires_at });
          return;
        }
        if (job.status === "failed") return setView({ kind: "ended", message: explainJobFailure(job.error) });
        if (job.status === "cancelled" || job.status === "expired") {
          return setView({ kind: "ended", message: "This job was deleted or has expired." });
        }
        setView({ kind: "waiting", job });
        timer = window.setTimeout(poll, Math.max(5, job.poll_after_s) * 1000);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && "status" in err && (err as { status: number }).status < 500) {
          return setView({ kind: "ended", message: explain(err) });
        }
        timer = window.setTimeout(poll, 30_000); // temporary trouble: keep trying, slowly
      }
    };
    void poll();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [record?.uploaded, jobId]);

  async function copy(what: string, text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(what);
  }

  async function remove() {
    if (!record || !window.confirm("Delete this transcript and its audio permanently?")) return;
    await (await apiFor(record)).deleteJob(jobId).catch(() => undefined);
    await jobs.delete(jobId);
    onDone();
  }

  const privateLink = record ? buildLink(location.origin, jobId, record.identity) : "";

  return (
    <section aria-labelledby="job-title">
      <h1 id="job-title" tabIndex={-1} ref={heading}>Your transcript</h1>

      {view.kind === "no_key" && (
        <p role="alert" className="error">
          This browser does not hold the key for this transcript. Open your saved private link instead: it contains the key.
        </p>
      )}

      {view.kind === "need_file" && (
        <div>
          <p>The upload of <strong>{view.record.file?.name}</strong> was interrupted. Choose the same file to continue from where it stopped.</p>
          <label htmlFor="resume" className="file-label">Same audio file</label>
          <input id="resume" type="file" onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            if (!sameFile(f, view.record.file!)) {
              return setView({ kind: "upload_failed", record: view.record, message: "That is a different file. Choose the file you started with." });
            }
            void upload(view.record, f);
          }} />
        </div>
      )}

      {view.kind === "upload_failed" && (
        <div>
          <p role="alert" className="error">{view.message}</p>
          <button type="button" onClick={() => (initialFile ? void upload(view.record, initialFile) : setView({ kind: "need_file", record: view.record }))}>
            Try again
          </button>
        </div>
      )}

      {record?.uploaded && view.kind !== "ended" && (
        <div className="link-box">
          <h2>Save your private link</h2>
          <p>
            This link is the only way to open the transcript on another device or after clearing this browser's data.
            It contains the decryption key, so anyone who has it can read the transcript. We cannot recover it for you.
          </p>
          <button type="button" onClick={() => void copy("link", privateLink)}>Copy private link</button>
        </div>
      )}

      <div role="status" aria-live="polite">
        {view.kind === "loading" && <p>Loading…</p>}
        {view.kind === "uploading" && (
          <div>
            <p>Encrypting and uploading: part {Math.min(view.done + 1, view.total)} of {view.total}. Keep this page open.</p>
            <progress max={view.total} value={view.done} aria-label="Upload progress" />
          </div>
        )}
        {view.kind === "waiting" && (
          <p>
            {view.job.status === "processing"
              ? "Transcribing now."
              : !view.job.worker_online
                ? "Uploaded. The transcription worker is offline; your file is safely queued and will be processed when it is back."
                : view.job.jobs_ahead
                  ? `Uploaded. Waiting in the queue: ${view.job.jobs_ahead} file${view.job.jobs_ahead === 1 ? "" : "s"} ahead of yours.`
                  : "Uploaded. Waiting for the worker to pick it up."}
            {" "}You can close this page once you have saved your private link.
          </p>
        )}
        {view.kind === "ended" && <p className="error">{view.message}</p>}
        {copied && <p>{copied === "link" ? "Private link copied." : "Transcript copied."}</p>}
      </div>

      {view.kind === "result" && (
        <div>
          <h2>Transcript</h2>
          <pre className="transcript" tabIndex={0}>{view.text}</pre>
          <div className="actions">
            <button type="button" onClick={() => void copy("text", view.text)}>Copy text</button>
            <a className="button" download="transcript.txt" href={`data:text/plain;charset=utf-8,${encodeURIComponent(view.text)}`}>Download .txt</a>
            <button type="button" className="danger" onClick={() => void remove()}>Delete</button>
          </div>
          {view.expiresAt && <p className="hint">Kept until {new Date(view.expiresAt * 1000).toLocaleString()}, then deleted automatically.</p>}
        </div>
      )}
    </section>
  );
}
