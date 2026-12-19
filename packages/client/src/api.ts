/** Typed client for the public API. One error type carries the server's machine-readable reason. */

export class ApiError extends Error {
  readonly status: number;
  readonly reason: string;
  readonly detail: Record<string, unknown>;

  constructor(status: number, reason: string, detail: Record<string, unknown> = {}) {
    super(`${status} ${reason}`);
    this.status = status;
    this.reason = reason;
    this.detail = detail;
  }
}

export interface UploadDescriptor {
  part_bytes: number;
  part_count: number;
  parts: string[];
  complete: string;
}

export interface ServiceStatus {
  state: string;
  worker_online: boolean;
  tier: string;
  limits: { max_file_bytes: number; max_duration_s: number };
  audio_recipients: string[];
}

export interface JobStatus {
  id: string;
  status: "awaiting_upload" | "queued" | "processing" | "succeeded" | "failed" | "cancelled" | "expired";
  progress: number | null;
  jobs_ahead?: number;
  worker_online: boolean;
  error?: { class: string; code: string };
  expires_at: number | null;
  poll_after_s: number;
}

export class Api {
  /**
   * @param base e.g. "" in the browser (same origin) or "http://localhost:8787" in Node
   * @param accessToken the job's link token; lets a client without the owner cookie reach its job
   */
  private readonly base: string;
  private readonly accessToken?: string;

  constructor(base: string, accessToken?: string) {
    this.base = base;
    this.accessToken = accessToken;
  }

  withToken(accessToken: string): Api {
    return new Api(this.base, accessToken);
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.accessToken) headers.set("X-Job-Token", this.accessToken);
    const res = await fetch(this.base + path, { ...init, headers, credentials: "same-origin" });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      throw new ApiError(res.status, typeof body.reason === "string" ? body.reason : "unknown", body);
    }
    return res;
  }

  async status(): Promise<ServiceStatus> {
    return (await this.request("/v1/status")).json();
  }

  async createJob(
    body: { source_bytes: number; duration_s?: number; key_envelope: string; transcript_recipient: string; access_token: string },
    idempotencyKey: string,
  ): Promise<{ id: string; status: string; upload: UploadDescriptor }> {
    const res = await this.request("/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    });
    return res.json();
  }

  async putPart(url: string, body: Uint8Array, signal?: AbortSignal): Promise<void> {
    await this.request(url, { method: "PUT", body: body as BodyInit, signal });
  }

  async uploadState(jobId: string): Promise<{ status: string; stored_parts: number[]; upload: UploadDescriptor }> {
    return (await this.request(`/v1/jobs/${jobId}/upload`)).json();
  }

  async completeUpload(url: string): Promise<{ id: string; status: string }> {
    return (await this.request(url, { method: "POST" })).json();
  }

  async job(jobId: string): Promise<JobStatus> {
    return (await this.request(`/v1/jobs/${jobId}`)).json();
  }

  async transcript(jobId: string): Promise<Uint8Array> {
    return new Uint8Array(await (await this.request(`/v1/jobs/${jobId}/transcript`)).arrayBuffer());
  }

  async deleteJob(jobId: string): Promise<void> {
    await this.request(`/v1/jobs/${jobId}`, { method: "DELETE" });
  }
}
