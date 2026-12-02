"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { BookOpen, CalendarDays, FileText, FlaskConical, Inbox, LayoutDashboard, ListChecks, LogOut, ScrollText, Settings, Stethoscope, Users, type LucideIcon } from "lucide-react";
import type { Permission } from "@/lib/auth/permissions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { ThemeToggle } from "@/components/ui/theme-toggle";

/** Only pages that exist are listed; entries are added as each screen is built. */
const NAV: { href: string; label: string; icon: LucideIcon; permission?: Permission }[] = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/dashboard/inbox", label: "Inbox", icon: Inbox, permission: "conversations.view" },
  { href: "/dashboard/calendar", label: "Calendar", icon: CalendarDays, permission: "appointments.view" },
  { href: "/dashboard/documents", label: "Documents", icon: FileText, permission: "documents.view" },
  { href: "/dashboard/patients", label: "Patients", icon: Users, permission: "patients.view" },
  { href: "/dashboard/tasks", label: "Tasks", icon: ListChecks, permission: "patients.view" },
  { href: "/dashboard/knowledge", label: "Knowledge Centre", icon: BookOpen, permission: "knowledge.view" },
  { href: "/dashboard/audit", label: "Audit log", icon: ScrollText, permission: "audit.view" },
  { href: "/dashboard/settings", label: "Settings", icon: Settings },
];

/** Shown only while WhatsApp is in mock mode (decided on the server). */
const SIMULATOR_NAV = { href: "/dashboard/simulator", label: "Simulator", icon: FlaskConical };

interface SidebarProps {
  practiceName: string;
  practices: { id: string; name: string }[];
  activePracticeId: string;
  roleLabel: string;
  /** What this role may do; nav items the role cannot use are hidden (the pages enforce it too). */
  permissions: Permission[];
  userEmail: string | undefined;
  showSimulator?: boolean;
}

export function Sidebar({ practiceName, practices, activePracticeId, roleLabel, permissions, userEmail, showSimulator = false }: SidebarProps) {
  const pathname = usePathname();
  const visible = NAV.filter((i) => !i.permission || permissions.includes(i.permission));
  const items = showSimulator && permissions.includes("knowledge.publish") ? [...visible, SIMULATOR_NAV] : visible;
  const router = useRouter();

  /** The server validates the choice against the user's real memberships before storing it. */
  async function switchPractice(practiceId: string) {
    const res = await fetch("/api/session/practice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ practiceId }),
    });
    if (res.ok) router.refresh();
  }

  async function signOut() {
    await createSupabaseBrowserClient().auth.signOut();
    router.push("/login");
    router.refresh();
  }

  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-sidebar-border bg-sidebar text-sidebar-foreground md:w-60 md:border-b-0 md:border-r">
      <div className="flex items-center gap-2 px-4 py-4">
        <span className="flex size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
          <Stethoscope className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold leading-tight">{practiceName}</p>
          <p className="text-xs text-muted-foreground">ClinicMate AI · {roleLabel}</p>
        </div>
      </div>
      {practices.length > 1 && (
        <div className="px-4 pb-2">
          <label htmlFor="practice-switcher" className="sr-only">Switch practice</label>
          <select
            id="practice-switcher"
            value={activePracticeId}
            onChange={(e) => switchPractice(e.target.value)}
            className="w-full rounded-lg border border-sidebar-border bg-card px-2 py-1.5 text-sm"
          >
            {practices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      )}
      <nav className="flex gap-1 px-2 pb-2 md:flex-1 md:flex-col md:pb-0">
        {items.map(({ href, label, icon: Icon }) => {
          const active = href === "/dashboard" ? pathname === href : pathname.startsWith(href);
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sidebar-ring",
                active && "bg-sidebar-primary text-sidebar-primary-foreground hover:bg-sidebar-primary hover:text-sidebar-primary-foreground",
              )}
            >
              <Icon className="size-4" />
              {label}
            </Link>
          );
        })}
      </nav>
      <div className="hidden border-t border-sidebar-border p-3 md:block">
        <p className="mb-2 truncate px-1 text-xs text-muted-foreground">{userEmail}</p>
        <ThemeToggle className="mb-2" />
        <Button variant="ghost" size="sm" className="w-full justify-start" onClick={signOut}>
          <LogOut className="size-4" /> Sign out
        </Button>
      </div>
    </aside>
  );
}
