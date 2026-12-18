"use client";

import { RotateCcw, Rocket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { LeadInput } from "@/lib/contracts";
import type { LeadPreset } from "@/lib/presets";
import { cn } from "@/lib/utils";

export interface LeadIntakeFormProps {
  lead: LeadInput;
  presets: LeadPreset[];
  selectedPresetId: string | null;
  consent: boolean;
  consentError?: string | null;
  running: boolean;
  wsEndpoint?: string;
  onChange: (lead: LeadInput) => void;
  onConsentChange: (consent: boolean) => void;
  onSelectPreset: (preset: LeadPreset) => void;
  onRun: () => void;
  onReset: () => void;
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
      <span className="font-medium tracking-wide uppercase">{label}</span>
      {children}
    </label>
  );
}

export function LeadIntakeForm({
  lead,
  presets,
  selectedPresetId,
  consent,
  consentError,
  running,
  wsEndpoint,
  onChange,
  onConsentChange,
  onSelectPreset,
  onRun,
  onReset,
}: LeadIntakeFormProps) {
  const patch = (partial: Partial<LeadInput>) => onChange({ ...lead, ...partial });

  return (
    <section className="rounded-xl border border-border/70 bg-card/70 backdrop-blur-sm">
      <div className="flex flex-col gap-3 border-b border-border/60 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            Lead Intake
          </h2>
          <p className="text-sm text-muted-foreground">
            One-click Vienna presets or edit the form, then launch the pipeline.
          </p>
        </div>
        {wsEndpoint ? (
          <p className="font-mono text-xs text-muted-foreground">WS {wsEndpoint}</p>
        ) : null}
      </div>

      <div className="space-y-4 px-4 py-4">
        <div className="flex flex-wrap gap-2">
          {presets.map((preset) => {
            const active = selectedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={running}
                onClick={() => onSelectPreset(preset)}
                className={cn(
                  "rounded-md border px-3 py-2 text-left transition-colors",
                  active
                    ? "border-primary/50 bg-primary/15 text-primary"
                    : "border-border/70 bg-background/40 text-foreground/80 hover:border-border hover:bg-muted/40"
                )}
              >
                <div className="text-sm font-semibold">{preset.shortLabel}</div>
                <div className="text-xs text-muted-foreground">
                  {preset.district} · {preset.languageTag}
                </div>
              </button>
            );
          })}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Name">
            <Input
              value={lead.name}
              disabled={running}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder="Lead name"
              className="h-10 text-base"
            />
          </Field>
          <Field label="Company">
            <Input
              value={lead.company}
              disabled={running}
              onChange={(e) => patch({ company: e.target.value })}
              placeholder="Company"
              className="h-10 text-base"
            />
          </Field>
          <Field label="Email">
            <Input
              value={lead.email ?? ""}
              disabled={running}
              onChange={(e) => patch({ email: e.target.value })}
              placeholder="email@company.at"
              className="h-10 text-base"
            />
          </Field>
          <Field label="Website">
            <Input
              value={lead.website ?? ""}
              disabled={running}
              onChange={(e) => patch({ website: e.target.value })}
              placeholder="https://"
              className="h-10 text-base"
            />
          </Field>
          <Field label="Language">
            <Select
              value={lead.language || "de"}
              onValueChange={(value) => {
                if (typeof value === "string") patch({ language: value });
              }}
              disabled={running}
            >
              <SelectTrigger className="h-10 w-full text-base">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="de">German (de)</SelectItem>
                <SelectItem value="en">English (en)</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <div className="sm:col-span-2 lg:col-span-3">
            <Field label="Message">
              <Textarea
                value={lead.message}
                disabled={running}
                onChange={(e) => patch({ message: e.target.value })}
                rows={3}
                placeholder="What the lead wrote in the web form…"
                className="text-base"
              />
            </Field>
          </div>
        </div>

        <div
          className={cn(
            "rounded-lg border px-3 py-3",
            consentError
              ? "border-red-500/40 bg-red-500/10"
              : "border-border/70 bg-background/30"
          )}
        >
          <label className="flex cursor-pointer items-start gap-3 text-sm leading-snug text-foreground/90">
            <input
              type="checkbox"
              checked={consent}
              disabled={running}
              onChange={(e) => onConsentChange(e.target.checked)}
              className="mt-0.5 size-4 shrink-0 rounded border-border accent-amber-400"
              required
            />
            <span>
              I consent to receive an immediate AI voice qualification call from
              LeadCaller / Wiener Renovierungsstudio. This opt-in is required
              before the pipeline can dial.
            </span>
          </label>
          {consentError ? (
            <p className="mt-2 text-sm text-red-200">{consentError}</p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="lg"
            disabled={running || !lead.name || !lead.company || !lead.message || !consent}
            onClick={onRun}
            className="h-11 gap-2 bg-amber-500/90 px-4 text-base text-zinc-950 hover:bg-amber-400"
          >
            <Rocket className="size-4" />
            {running ? "Pipeline running…" : "Run 3-Agent Pipeline"}
          </Button>
          <Button
            variant="outline"
            size="lg"
            disabled={running}
            onClick={onReset}
            className="h-11 gap-2 text-base"
          >
            <RotateCcw className="size-4" />
            Reset
          </Button>
        </div>
      </div>
    </section>
  );
}
