"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";

/**
 * Mounts next-themes so the `.dark` class is actually set on <html>.
 *
 * globals.css defines a full dark palette, and the toast component already asks next-themes which
 * theme is active, but without a provider nothing ever set the class: the product rendered light
 * only. `attribute="class"` matches `@custom-variant dark (&:is(.dark *))` in globals.css.
 *
 * `defaultTheme="system"` follows the device, which is what someone working a late shift expects.
 * The choice is stored per browser, so it does not follow a user between devices; that would need
 * a user preference on the server, which is a product decision rather than a styling one.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      {children}
    </NextThemesProvider>
  );
}
