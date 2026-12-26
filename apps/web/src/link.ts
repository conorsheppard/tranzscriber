/**
 * Private links look like /j/{jobId}#{identity}. The part after # is the secret: browsers
 * never send it to a server. The page stores it in this browser and removes it from the
 * address bar, so it is not left on screen or in the history.
 */
export interface ParsedLink {
  jobId: string;
  identity: string | null;
}

const JOB_PATH = /^\/j\/([A-Za-z0-9_-]{16,64})$/;
const IDENTITY = /^AGE-SECRET-KEY-1[A-Z0-9]{50,}$/;

export function parseLink(pathname: string, hash: string): ParsedLink | null {
  const match = JOB_PATH.exec(pathname);
  if (!match) return null;
  const fragment = hash.startsWith("#") ? hash.slice(1) : hash;
  return { jobId: match[1]!, identity: IDENTITY.test(fragment) ? fragment : null };
}

export function buildLink(origin: string, jobId: string, identity: string): string {
  return `${origin}/j/${jobId}#${identity}`;
}

/** Replace the address-bar entry with the link minus its secret. Does not add a history entry. */
export function hideSecret(jobId: string): void {
  history.replaceState(null, "", `/j/${jobId}`);
}
