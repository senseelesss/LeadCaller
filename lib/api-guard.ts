import { requireIdentity } from "../cursor/identity";

/** Refuse POSTs that browsers mark as cross-site. Missing header is allowed (non-browser / same-origin). */
export function refuseCrossSitePost(request: Request): Response | null {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  return null;
}

/**
 * Gate every mutating / paid API route behind the signed-in Grok Build viewer
 * (or the simulated local viewer when CURSOR_APP_ID is unset).
 */
export async function requireAppViewer(request: Request): Promise<Response | null> {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) {
    return identity;
  }
  return null;
}

export async function guardMutatingApi(request: Request): Promise<Response | null> {
  const crossSite = refuseCrossSitePost(request);
  if (crossSite) return crossSite;
  return requireAppViewer(request);
}

/** Clamp stage pacing delays so a client cannot hold a pipeline slot indefinitely. */
export function clampTurnDelayMs(value: unknown, maxMs = 2_000): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value <= 0) return 0;
  return Math.min(Math.floor(value), maxMs);
}
