import type { LeadInput } from "@/lib/contracts";

export interface LeadPreset {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
  languageTag: string;
  district: string;
  lead: LeadInput;
}

export const LEAD_PRESETS: LeadPreset[] = [
  {
    id: "cafe-lindengasse",
    label: "Café Lindengasse",
    shortLabel: "Café Lindengasse",
    description: "1070 Neubau · main room refresh before spring",
    languageTag: "DE",
    district: "1070 Neubau",
    lead: {
      lead_id: "a9f8c2d1-4b7e-4c1a-9f31-8b2d5a6e1070",
      name: "Markus Huber",
      company: "Café Lindengasse",
      email: "markus@cafe-lindengasse.at",
      phone: "+43 1 523 4810",
      website: "https://cafe-lindengasse.at",
      message:
        "Hallo, wir möchten den Hauptraum unseres Cafés in 1070 Wien vor der Frühlingssaison auffrischen und neu gestalten. Wichtig wäre uns eine kurze Schließzeit. Können wir kurz sprechen?",
      language: "de",
    },
  },
  {
    id: "ordination-weiss",
    label: "Ordination Dr. Weiss",
    shortLabel: "Ordination Dr. Weiss",
    description: "1010 Innere Stadt · reception & waiting room redesign",
    languageTag: "DE",
    district: "1010 Innere Stadt",
    lead: {
      lead_id: "b2c4e8f0-1a3d-4e5f-9c70-6d8e9f0a1010",
      name: "Dr. Clara Weiss",
      company: "Ordination Dr. Weiss",
      email: "clara.weiss@ordination-weiss.at",
      phone: "+43 1 512 7780",
      website: "https://ordination-weiss.at",
      message:
        "Guten Tag, wir planen eine Neugestaltung von Empfang und Wartezimmer unserer Ordination in der Inneren Stadt. Bauarbeiten nur am Wochenende möglich, idealerweise Start im Februar. Bitte um Rückruf.",
      language: "de",
    },
  },
  {
    id: "boutique-hotel-spittelberg",
    label: "Boutique Hotel Spittelberg",
    shortLabel: "Hotel Spittelberg",
    description: "1070 Wien · lobby + breakfast lounge before summer peak",
    languageTag: "EN",
    district: "1070 Wien",
    lead: {
      lead_id: "c3d5f9a1-2b4e-4f60-ad81-7e9f0a1b1070",
      name: "Daniel Novak",
      company: "Boutique Hotel Spittelberg",
      email: "daniel.novak@spittelberg-hotel.at",
      phone: "+43 1 526 9100",
      website: "https://spittelberg-hotel.at",
      message:
        "Hello, we want to upgrade our lobby and breakfast lounge before the summer tourist peak. Looking for a refined but durable finish with minimal guest disruption. Happy to discuss schedule and budget on a call.",
      language: "en",
    },
  },
];

export function getPresetById(id: string): LeadPreset | undefined {
  return LEAD_PRESETS.find((preset) => preset.id === id);
}
