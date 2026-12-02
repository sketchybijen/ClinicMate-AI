"use client";

import { useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { Laptop, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";

const OPTIONS = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "system", label: "Match my device", Icon: Laptop },
  { value: "dark", label: "Dark", Icon: Moon },
] as const;

/** The mounted flag never changes after hydration, so there is nothing to subscribe to. */
const subscribeNever = () => () => {};

/**
 * Light / system / dark, as three buttons rather than a cycling one: the current choice is visible
 * without clicking, and "system" is reachable directly instead of by guessing how many presses it
 * takes.
 *
 * Until the component mounts, the browser's stored choice is unknown on the server, so the buttons
 * render unselected rather than guessing and flipping after hydration.
 */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  // false while rendering on the server, true in the browser, with no state update to schedule.
  const mounted = useSyncExternalStore(subscribeNever, () => true, () => false);

  return (
    <div
      role="group"
      aria-label="Colour theme"
      className={cn("inline-flex items-center gap-0.5 rounded-lg border border-sidebar-border p-0.5", className)}
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const selected = mounted && theme === value;
        return (
          <button
            key={value}
            type="button"
            onClick={() => setTheme(value)}
            aria-pressed={selected}
            title={label}
            className={cn(
              "flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sidebar-ring",
              selected && "bg-sidebar-primary text-sidebar-primary-foreground hover:bg-sidebar-primary hover:text-sidebar-primary-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            <span className="sr-only">{label}</span>
          </button>
        );
      })}
    </div>
  );
}
