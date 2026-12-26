/**
 * What this browser remembers about its jobs, in IndexedDB.
 *
 * IndexedDB (not localStorage) because it can hold a CryptoKey object without exposing
 * its bytes: the content key is stored non-extractable, so an upload can resume after a
 * restart, yet no script can read the key material back out.
 */
export interface JobRecord {
  jobId: string;
  /** age identity: the private link's secret and the transcript's decryption key. */
  identity: string;
  /** Present until the upload is committed. */
  contentKey?: CryptoKey;
  file?: { name: string; size: number; lastModified: number };
  uploaded: boolean;
  createdAt: number;
}

const DB_NAME = "tranzscriber";
const STORE = "jobs";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "jobId" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

export const jobs = {
  get: (jobId: string) => run<JobRecord | undefined>("readonly", (s) => s.get(jobId)),
  put: (record: JobRecord) => run("readwrite", (s) => s.put(record)).then(() => undefined),
  delete: (jobId: string) => run("readwrite", (s) => s.delete(jobId)).then(() => undefined),
  all: () => run<JobRecord[]>("readonly", (s) => s.getAll()),
};
