import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface CliArgs {
  inputPath: string;
  outputPath?: string;
}

export function parseAgentCliArgs(argv: string[], defaultFixture: string): CliArgs {
  let inputPath: string | undefined;
  let outputPath: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" || arg === "-o") {
      outputPath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--out=")) {
      outputPath = arg.slice("--out=".length);
    } else if (!arg.startsWith("-") && !inputPath) {
      inputPath = arg;
    }
  }

  return {
    inputPath: inputPath ?? defaultFixture,
    outputPath,
  };
}

export async function readJsonFile(filePath: string): Promise<unknown> {
  const resolved = path.resolve(/*turbopackIgnore: true*/ process.cwd(), filePath);
  const raw = await readFile(resolved, "utf-8");
  return JSON.parse(raw);
}

export async function writeJsonOutput(data: unknown, outputPath?: string): Promise<void> {
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  if (outputPath) {
    const resolved = path.resolve(/*turbopackIgnore: true*/ process.cwd(), outputPath);
    await writeFile(resolved, serialized, "utf-8");
  }
  process.stdout.write(serialized);
}

export function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === path.resolve(new URL(metaUrl).pathname);
}
