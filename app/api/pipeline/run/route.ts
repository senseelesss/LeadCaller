import { LeadInputSchema } from "@/lib/contracts";
import { runPipeline } from "@/orchestrator";

const MAX_CONCURRENT_RUNS = 3;
let activeRuns = 0;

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

  if (activeRuns >= MAX_CONCURRENT_RUNS) {
    return Response.json(
      { error: "Too many concurrent pipeline runs (max 3). Try again shortly." },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const record = (body ?? {}) as Record<string, unknown>;
  const { turnDelayMs, callerMode, ...leadFields } = record;

  const parsed = LeadInputSchema.safeParse(leadFields);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid lead input", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      activeRuns += 1;
      const send = (event: unknown) => {
        controller.enqueue(
          encoder.encode(`event: pipeline\ndata: ${JSON.stringify(event)}\n\n`)
        );
      };

      try {
        await runPipeline(parsed.data, {
          callerMode:
            callerMode === "auto" ||
            callerMode === "mazed" ||
            callerMode === "grok-sim" ||
            callerMode === "demo"
              ? callerMode
              : undefined,
          turnDelayMs: typeof turnDelayMs === "number" ? turnDelayMs : undefined,
          onEvent: send,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        send({
          run_id: "error",
          agent: "closer",
          status: "error",
          payload: { message },
          ts: Date.now(),
        });
      } finally {
        activeRuns = Math.max(0, activeRuns - 1);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
