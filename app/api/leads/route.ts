import { randomUUID } from "node:crypto";
import { LeadInputSchema } from "@/lib/contracts";

function refuseCrossSitePost(request: Request): Response | null {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  return null;
}

export async function POST(request: Request) {
  const blocked = refuseCrossSitePost(request);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const record =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};

  if (record.consent !== true) {
    return Response.json(
      { error: "Consent is required before starting an AI call." },
      { status: 400 }
    );
  }

  try {
    const lead = LeadInputSchema.parse(record);
    const leadId = lead.lead_id || randomUUID();
    const roomName = `leadcaller-${leadId.slice(0, 8)}`;

    // LiveKit token minting happens when LIVEKIT_* secrets are configured.
    // For the hackathon demo we always return a browser-join URL that works
    // with the demo Caller path on /call.
    const callUrl = `/call?lead_id=${encodeURIComponent(leadId)}&room=${encodeURIComponent(roomName)}`;
    const dashboardUrl = `/dashboard`;

    return Response.json({
      lead_id: leadId,
      room_name: roomName,
      status: "ringing",
      call_url: callUrl,
      dashboard_url: dashboardUrl,
      livekit_configured: Boolean(
        process.env.LIVEKIT_URL &&
          process.env.LIVEKIT_API_KEY &&
          process.env.LIVEKIT_API_SECRET
      ),
      demo_browser_call: process.env.DEMO_BROWSER_CALL !== "false",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json({ error: message }, { status: 400 });
  }
}
