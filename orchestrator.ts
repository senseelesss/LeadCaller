import type {
  Brief,
  CloserDeliveryStatus,
  LeadInput,
  PipelineEvent,
  Result,
  Transcript,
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

export async function runPipeline(
  _lead: LeadInput,
  _options?: OrchestratorOptions
): Promise<PipelineRunResult> {
  throw new Error("Orchestrator not yet implemented");
}
