import { useEffect, useState } from "react";
import { Home } from "./Home.tsx";
import { JobPage } from "./JobPage.tsx";
import { hideSecret, parseLink } from "./link.ts";
import { jobs } from "./store.ts";

type Route = { page: "home" } | { page: "job"; jobId: string } | { page: "loading" };

/**
 * Two pages, so the router is a few lines instead of a dependency. On a private link, the
 * secret is first saved in this browser and removed from the address bar; only then does
 * the job page render.
 */
async function resolveRoute(): Promise<Route> {
  const link = parseLink(location.pathname, location.hash);
  if (!link) return { page: "home" };
  if (link.identity) {
    const existing = await jobs.get(link.jobId);
    if (!existing) await jobs.put({ jobId: link.jobId, identity: link.identity, uploaded: true, createdAt: Date.now() });
    hideSecret(link.jobId);
  }
  return { page: "job", jobId: link.jobId };
}

/** A File cannot be stored between page loads, so the one just chosen is handed over in memory. */
const pendingFiles = new Map<string, File>();

export function App() {
  const [route, setRoute] = useState<Route>({ page: "loading" });

  useEffect(() => {
    const update = () => void resolveRoute().then(setRoute);
    update();
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);

  const go = (path: string) => {
    history.pushState(null, "", path);
    void resolveRoute().then(setRoute);
  };

  return (
    <div className="page">
      <header>
        <a href="/" onClick={(e) => { e.preventDefault(); go("/"); }}>Tranzscriber</a>
      </header>
      <main>
        {route.page === "home" && (
          <Home onCreated={(jobId, file) => { pendingFiles.set(jobId, file); go(`/j/${jobId}`); }} />
        )}
        {route.page === "job" && (
          <JobPage key={route.jobId} jobId={route.jobId} initialFile={pendingFiles.get(route.jobId)} onDone={() => go("/")} />
        )}
      </main>
      <footer>
        Files are encrypted in your browser before upload. This is a personal project with no service guarantee.
      </footer>
    </div>
  );
}
