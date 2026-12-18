import { connection } from "next/server";
import { NextResponse } from "next/server";
import { getIntegrationModes } from "@/lib/integrations";
import { LEAD_PRESETS } from "@/lib/presets";

export async function GET() {
  await connection();
  return NextResponse.json({
    integrations: getIntegrationModes(),
    presets: LEAD_PRESETS,
  });
}
