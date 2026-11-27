"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BookOpen, FlaskConical, LayoutDashboard, LogOut, MessageCircleHeart, Settings, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

/** Only pages that exist are listed; entries are added as each screen is built. */
const NAV: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/dashboard/knowledge", label: "Knowledge Centre", icon: BookOpen },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];

/** Shown only while WhatsApp is in mock mode (decided on the server). */
const SIMULATOR_NAV = { href: "/dashboard/simulator", label: "Simulator", icon: FlaskConical };

export function Sidebar({ salonName, userEmail, showSimulator = false }: { salonName: string; userEmail: string | undefined; showSimulator?: boolean }) {
  const pathname = usePathname();
  const items = showSimulator ? [...NAV, SIMULATOR_NAV] : NAV;
  const router = useRouter();

  async function signOut() {
    await createSupabaseBrowserClient().auth.signOut();
    router.push("/login");
    router.refresh();
  }

  return (
    <aside className="flex w-full shrink-0 flex-col border-b bg-card md:w-60 md:border-b-0 md:border-r">
      <div className="flex items-center gap-2 px-4 py-4">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <MessageCircleHeart className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold leading-tight">{salonName}</p>
          <p className="text-xs text-muted-foreground">ClinicMate AI</p>
        </div>
      </div>
      <nav className="flex gap-1 px-2 pb-2 md:flex-1 md:flex-col md:pb-0">
        {items.map(({ href, label, icon: Icon }) => {
          const active = href === "/dashboard" ? pathname === href : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                active && "bg-muted text-foreground",
              )}
            >
              <Icon className="size-4" />
              {label}
            </Link>
          );
        })}
      </nav>
      <div className="hidden border-t p-3 md:block">
        <p className="mb-2 truncate px-1 text-xs text-muted-foreground">{userEmail}</p>
        <Button variant="ghost" size="sm" className="w-full justify-start" onClick={signOut}>
          <LogOut className="size-4" /> Sign out
        </Button>
      </div>
    </aside>
  );
}
