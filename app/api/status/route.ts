import { connection } from "next/server";
import { NextResponse } from "next/server";
import { requireIdentity } from "../../../cursor/identity";
import { getIntegrationModes } from "@/lib/integrations";
import { LEAD_PRESETS } from "@/lib/presets";

export async function GET(request: Request) {
  await connection();
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;

  return NextResponse.json(
    {
      integrations: getIntegrationModes(),
      presets: LEAD_PRESETS,
      livekit: Boolean(
        process.env.LIVEKIT_URL?.trim() &&
          process.env.LIVEKIT_API_KEY?.trim() &&
          process.env.LIVEKIT_API_SECRET?.trim()
      ),
      mazed_url_set: Boolean(process.env.MAZED_API_URL?.trim()),
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
