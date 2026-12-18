import { randomUUID } from "node:crypto";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { runCaller } from "@/agents/caller";
import { runCloser } from "@/agents/closer";
import { runScout } from "@/agents/scout";
import {
  LeadInputSchema,
  type AgentName,
  type AgentStatus,
  type Brief,
  type CloserDeliveryStatus,
  type LeadInput,
  type PipelineEvent,
  type Result,
  type Transcript,
} from "@/lib/contracts";

export interface OrchestratorOptions {
  runId?: string;
  onEvent?: (event: PipelineEvent) => void;
  callerMode?: "auto" | "mazed" | "grok-sim" | "demo";
  turnDelayMs?: number;
  skipDeliveries?: boolean;
}

export interface PipelineRunResult {
  run_id: string;
  lead: LeadInput;
  brief: Brief;
  transcript: Transcript;
  result: Result;
  delivery: CloserDeliveryStatus;
  events: PipelineEvent[];
}

function emitEvent(
  events: PipelineEvent[],
  onEvent: ((event: PipelineEvent) => void) | undefined,
  runId: string,
  agent: AgentName,
  status: AgentStatus,
  payload: unknown
): PipelineEvent {
  const event: PipelineEvent = {
    run_id: runId,
    agent,
    status,
    payload,
    ts: Date.now(),
  };
  events.push(event);
  onEvent?.(event);
  return event;
}

export async function runPipeline(
  lead: LeadInput,
  options?: OrchestratorOptions
): Promise<PipelineRunResult> {
  const validatedLead = LeadInputSchema.parse(lead);
  const runId = options?.runId ?? randomUUID();
  const events: PipelineEvent[] = [];
  const onEvent = options?.onEvent;

  let brief: Brief | undefined;
  let transcript: Transcript | undefined;

  try {
    emitEvent(events, onEvent, runId, "scout", "working", {
      step: "start",
      lead: validatedLead,
    });
    brief = await runScout(validatedLead);
    emitEvent(events, onEvent, runId, "scout", "done", brief);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitEvent(events, onEvent, runId, "scout", "error", { message });
    throw error;
  }

  try {
    emitEvent(events, onEvent, runId, "caller", "working", {
      step: "dialing",
      brief,
    });
    transcript = await runCaller(brief, {
      mode: options?.callerMode,
      turnDelayMs: options?.turnDelayMs,
      onTurn: (turn, state) => {
        emitEvent(events, onEvent, runId, "caller", "working", {
          step: "turn",
          turn,
          state,
        });
      },
    });
    emitEvent(events, onEvent, runId, "caller", "done", transcript);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitEvent(events, onEvent, runId, "caller", "error", { message });
    throw error;
  }

  try {
    emitEvent(events, onEvent, runId, "closer", "working", {
      step: "analyzing",
      transcript,
    });
    const closerOutput = await runCloser(transcript, {
      brief,
      skipDeliveries: options?.skipDeliveries,
    });
    emitEvent(events, onEvent, runId, "closer", "done", closerOutput);

    return {
      run_id: runId,
      lead: validatedLead,
      brief,
      transcript,
      result: closerOutput.result,
      delivery: closerOutput.delivery,
      events,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emitEvent(events, onEvent, runId, "closer", "error", { message });
    throw error;
  }
}

const wsClients = new Set<WebSocket>();

function broadcastPipelineEvent(event: PipelineEvent): void {
  const serialized = JSON.stringify(event);
  for (const client of wsClients) {
    if (client.readyState === client.OPEN) {
      client.send(serialized);
    }
  }
}

export function startOrchestratorWsServer(port?: number): WebSocketServer {
  const listenPort = port ?? Number(process.env.WS_PORT || 43124);
  const wss = new WebSocketServer({ host: "127.0.0.1", port: listenPort });

  wss.on("connection", (socket) => {
    wsClients.add(socket);
    socket.send(
      JSON.stringify({
        type: "hello",
        message: "LeadCaller orchestrator ready",
        ts: Date.now(),
      })
    );

    socket.on("message", async (raw) => {
      try {
        const data = JSON.parse(String(raw)) as { type?: string; lead?: unknown };
        if (data.type !== "run" || !data.lead) return;

        const lead = LeadInputSchema.parse(data.lead);
        await runPipeline(lead, {
          onEvent: broadcastPipelineEvent,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (socket.readyState === socket.OPEN) {
          socket.send(
            JSON.stringify({
              type: "error",
              message,
              ts: Date.now(),
            })
          );
        }
      }
    });

    socket.on("close", () => {
      wsClients.delete(socket);
    });
  });

  process.stderr.write(`Orchestrator WebSocket listening on ws://127.0.0.1:${listenPort}\n`);
  return wss;
}

function isOrchestratorMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(new URL(import.meta.url).pathname);
}

async function main(): Promise<void> {
  // Dynamic path keeps API route bundles from statically tracing CLI filesystem helpers.
  const cliPath = "@/lib/" + "cli";
  const { parseAgentCliArgs, readJsonFile, writeJsonOutput } = await import(cliPath);
  const argv = process.argv.slice(2);
  if (argv.includes("--serve")) {
    startOrchestratorWsServer();
    return;
  }

  const args = parseAgentCliArgs(argv, "fixtures/lead.json");
  const raw = await readJsonFile(args.inputPath);
  const lead = LeadInputSchema.parse(raw);
  const result = await runPipeline(lead, { skipDeliveries: false });
  await writeJsonOutput(
    {
      run_id: result.run_id,
      lead: result.lead,
      brief: result.brief,
      transcript: result.transcript,
      result: result.result,
      delivery: result.delivery,
      event_count: result.events.length,
    },
    args.outputPath
  );
}

if (isOrchestratorMain()) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
