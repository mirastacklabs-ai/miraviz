// Shared page watcher (C1): console errors (incl. CSP violations), page errors and every request the page makes.
import type { Page } from "@playwright/test";

export interface Watch {
  errors: string[];
  requests: Array<{ url: string; method: string; body: string | null }>;
  /** CSP violations seen by the page (securitypolicyviolation events) plus failed requests. */
  csp: () => Promise<string[]>;
}

export async function watch(page: Page): Promise<Watch> {
  const w: Watch = { errors: [], requests: [], csp: async () => [] };
  page.on("console", (m) => {
    if (m.type() === "error") w.errors.push(`console.error: ${m.text()}`);
  });
  page.on("pageerror", (e) => w.errors.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) =>
    w.errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText ?? ""}`),
  );
  page.on("request", (r) =>
    w.requests.push({ url: r.url(), method: r.method(), body: r.postData() }),
  );
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = seen;
    document.addEventListener("securitypolicyviolation", (e) =>
      seen.push(`${e.violatedDirective} blocked ${e.blockedURI}`),
    );
  });
  w.csp = () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
  return w;
}
