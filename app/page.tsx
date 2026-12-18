import Link from "next/link";
import { LandingForm } from "@/components/landing-form";

export default function HomePage() {
  return (
    <main className="relative flex-1 overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(251,191,36,0.12),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(56,189,248,0.08),_transparent_45%)]" />
      <div className="relative">
        <nav className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-5">
          <div className="text-base font-semibold tracking-wide sm:text-lg">
            LeadCaller
          </div>
          <div className="flex gap-4 text-sm text-muted-foreground sm:text-base">
            <Link href="/dashboard" className="hover:text-foreground">
              Dashboard
            </Link>
            <Link href="/call?demo=1" className="hover:text-foreground">
              Call room
            </Link>
          </div>
        </nav>
        <LandingForm />
      </div>
    </main>
  );
}
