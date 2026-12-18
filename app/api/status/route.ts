import { connection } from "next/server";
import { NextResponse } from "next/server";
import { requireIdentity } from "../../../cursor/identity";
import { getIntegrationHealth } from "@/lib/integrations";
import { LEAD_PRESETS } from "@/lib/presets";

export async function GET(request: Request) {
  await connection();
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;

  const health = getIntegrationHealth();

  return NextResponse.json(
    {
      // Backward-compatible fields
      integrations: health.integrations,
      presets: LEAD_PRESETS,
      // Rich health map for green/red dots
      services: health.services,
      details: health.details,
      // Extra convenience flags (non-breaking)
      livekit: health.services.livekit,
      mazed_url_set: Boolean(process.env.MAZED_API_URL?.trim()),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
