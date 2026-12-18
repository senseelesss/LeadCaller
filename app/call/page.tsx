import Link from "next/link";
import { CallRoom } from "@/components/call-room";

export default function CallPage() {
  return (
    <main className="relative flex min-h-full flex-1 flex-col">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(56,189,248,0.10),_transparent_50%)]" />
      <div className="relative flex flex-1 flex-col">
        <nav className="mx-auto flex w-full max-w-5xl items-center justify-between px-4 py-5">
          <Link href="/" className="text-sm font-semibold tracking-wide">
            LeadCaller
          </Link>
          <Link
            href="/dashboard"
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            Live dashboard
          </Link>
        </nav>
        <CallRoom />
      </div>
    </main>
  );
}
