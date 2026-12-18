import { runCaller } from "@/agents/caller";
import { runCloser } from "@/agents/closer";
import { runScout } from "@/agents/scout";
import { guardMutatingApi } from "@/lib/api-guard";
import {
  AgentNameSchema,
  BriefSchema,
  LeadInputSchema,
  TranscriptSchema,
} from "@/lib/contracts";

export async function POST(
  request: Request,
  context: { params: Promise<{ agent: string }> }
) {
  const blocked = await guardMutatingApi(request);
  if (blocked) return blocked;

  const { agent: agentParam } = await context.params;
  const agentParsed = AgentNameSchema.safeParse(agentParam);
  if (!agentParsed.success) {
    return Response.json(
      { error: "Unknown agent. Use scout, caller, or closer." },
      { status: 404 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const agent = agentParsed.data;

  try {
    if (agent === "scout") {
      const lead = LeadInputSchema.parse(body);
      const brief = await runScout(lead);
      return Response.json(
        { agent, output: brief },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    if (agent === "caller") {
      const brief = BriefSchema.parse(body);
      const transcript = await runCaller(brief);
      return Response.json(
        { agent, output: transcript },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    const record =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {};
    const transcript = TranscriptSchema.parse(
      "transcript" in record ? record.transcript : body
    );
    let brief = undefined;
    if ("brief" in record && record.brief != null) {
      brief = BriefSchema.parse(record.brief);
    }
    const closer = await runCloser(transcript, {
      brief,
      skipDeliveries: false,
    });
    return Response.json(
      { agent, output: closer },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Response.json({ error: message }, { status: 500 });
  }
}
