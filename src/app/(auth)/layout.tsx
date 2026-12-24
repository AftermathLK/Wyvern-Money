import { LogoMark } from "@/components/brand/logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative grid min-h-dvh place-items-center overflow-hidden px-4 py-10">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute top-[-20%] left-1/2 size-[640px] -translate-x-1/2 rounded-full bg-networth/10 blur-[120px]" />
        <div className="absolute right-[-10%] bottom-[-25%] size-[420px] rounded-full bg-amber-500/5 blur-[100px]" />
      </div>
      <div className="relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <LogoMark className="size-12" />
          <div>
            <div className="text-lg font-semibold tracking-tight">Wyvern Money</div>
            <div className="text-sm text-muted-foreground">Your hoard, privately kept.</div>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}
