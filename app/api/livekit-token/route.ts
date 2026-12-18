import { randomUUID } from "node:crypto";
import {
  AccessToken,
  AgentDispatchClient,
  RoomServiceClient,
} from "livekit-server-sdk";
import { guardMutatingApi } from "@/lib/api-guard";
import { BriefSchema } from "@/lib/contracts";

const AGENT_NAME = "leadcaller-lena";

function livekitConfigured(): boolean {
  return Boolean(
    process.env.LIVEKIT_URL?.trim() &&
      process.env.LIVEKIT_API_KEY?.trim() &&
      process.env.LIVEKIT_API_SECRET?.trim()
  );
}

export async function GET() {
  return Response.json(
    {
      configured: livekitConfigured(),
      mazed_key: Boolean(process.env.MAZED_API_KEY?.trim()),
      mazed_url:
        process.env.MAZED_API_URL?.trim() || "https://percept.mazed.ai",
      agent_name: AGENT_NAME,
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function POST(request: Request) {
  const blocked = await guardMutatingApi(request);
  if (blocked) return blocked;

  if (!livekitConfigured()) {
    return Response.json(
      {
        error:
          "LiveKit is not configured. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET (cloud.livekit.io → project → Settings → Keys).",
        configured: false,
      },
      { status: 503 }
    );
  }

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

  let brief = undefined;
  if (record.brief != null) {
    try {
      brief = BriefSchema.parse(record.brief);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return Response.json({ error: `Invalid brief: ${message}` }, { status: 400 });
    }
  }

  const leadId =
    (typeof record.lead_id === "string" && record.lead_id) ||
    brief?.lead_id ||
    randomUUID();
  const roomName =
    (typeof record.room === "string" && record.room) ||
    `leadcaller-${leadId.slice(0, 8)}-${Date.now().toString(36)}`;
  const identity =
    (typeof record.identity === "string" && record.identity) ||
    `lead-${leadId.slice(0, 8)}`;
  const displayName =
    (typeof record.name === "string" && record.name) ||
    brief?.name ||
    "Lead";

  const livekitUrl = process.env.LIVEKIT_URL!.trim();
  const apiKey = process.env.LIVEKIT_API_KEY!.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET!.trim();

  const metadata = JSON.stringify({
    lead_id: leadId,
    brief: brief ?? null,
    participant_identity: identity,
  });

  try {
    const httpUrl = livekitUrl.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
    const rooms = new RoomServiceClient(httpUrl, apiKey, apiSecret);
    await rooms.createRoom({
      name: roomName,
      metadata,
      emptyTimeout: 60 * 10,
      maxParticipants: 6,
    });

    try {
      const dispatch = new AgentDispatchClient(httpUrl, apiKey, apiSecret);
      await dispatch.createDispatch(roomName, AGENT_NAME, {
        metadata,
      });
    } catch (dispatchError) {
      // Worker may pick up the room via explicit dispatch later; still return a join token.
      console.warn(
        "Agent dispatch failed (is voice-agent running?):",
        dispatchError instanceof Error ? dispatchError.message : dispatchError
      );
    }

    const token = new AccessToken(apiKey, apiSecret, {
      identity,
      name: displayName,
      ttl: "30m",
      metadata: JSON.stringify({ lead_id: leadId }),
    });
    token.addGrant({
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const jwt = await token.toJwt();

    return Response.json(
      {
        configured: true,
        serverUrl: livekitUrl,
        token: jwt,
        roomName,
        identity,
        agentName: AGENT_NAME,
        lead_id: leadId,
        mazed: {
          model: "percept-1",
          docs: "https://percept.mazed.ai",
          english_only_beta: true,
        },
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json({ error: message }, { status: 500 });
  }
}
