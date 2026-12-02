"use client";

/**
 * Searchable patient picker, shared by every form that needs to name a patient (booking, tasks).
 *
 * Search-backed on purpose: a practice can hold tens of thousands of patients, so the list is never
 * loaded up front. Built on Base UI's Combobox, which supplies the combobox/listbox roles, the
 * active-descendant wiring and the keyboard behaviour (arrows, Enter, Escape, Home/End) that the
 * previous hand-rolled list of buttons did not have.
 *
 * `filter={null}` because the server has already filtered: re-filtering in the browser would hide
 * results the API deliberately returned.
 */

import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, ChevronDownIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { api, formatDate } from "./api";

export interface PatientOption {
  id: string;
  displayName: string;
  dateOfBirth?: string | null;
}

/** What the API's patient search returns; only the fields the picker shows. */
interface PatientHit {
  id: string;
  displayName: string;
  dateOfBirth: string | null;
}

/** Below this, searching costs a round trip and returns most of the practice. */
const MIN_QUERY = 2;
const DEBOUNCE_MS = 250;

export function PatientCombobox({
  id,
  value,
  onChange,
  disabled,
  placeholder = "Search by name",
  limit = 8,
  invalid,
  describedBy,
  required,
}: {
  id: string;
  value: PatientOption | null;
  onChange: (patient: PatientOption | null) => void;
  disabled?: boolean;
  placeholder?: string;
  limit?: number;
  invalid?: boolean;
  describedBy?: string;
  required?: boolean;
}) {
  const [results, setResults] = useState<PatientOption[]>([]);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const [pending, startTransition] = useTransition();

  // One in-flight search at a time: an older, slower response must not overwrite a newer one.
  const requestRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const term = query.trim();

  // The chosen patient stays in the list, or the combobox would consider the selection unknown
  // while fresh results are loading.
  const items = useMemo(() => {
    if (!value || results.some((p) => p.id === value.id)) return results;
    return [...results, value];
  }, [results, value]);

  const search = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (debounceRef.current) clearTimeout(debounceRef.current);

      if (trimmed.length < MIN_QUERY) {
        requestRef.current += 1; // cancel anything in flight
        setResults([]);
        setFailed(false);
        return;
      }

      const request = (requestRef.current += 1);
      debounceRef.current = setTimeout(() => {
        startTransition(async () => {
          const res = await api<PatientHit[]>("GET", `/api/patients?q=${encodeURIComponent(trimmed)}&limit=${limit}`);
          if (request !== requestRef.current) return; // a newer search has overtaken this one
          setFailed(!res.ok);
          setResults(res.ok ? (res.data ?? []) : []);
        });
      }, DEBOUNCE_MS);
    },
    [limit],
  );

  const status = pending
    ? "Searching…"
    : failed
      ? "Could not search for patients. Check your connection and try again."
      : term.length > 0 && term.length < MIN_QUERY
        ? `Type at least ${MIN_QUERY} letters`
        : term.length >= MIN_QUERY && results.length === 0
          ? `No patients match “${term}”.`
          : term === "" && !value
            ? "Start typing a patient's name"
            : null;

  return (
    <Combobox.Root<PatientOption, false>
      items={items}
      value={value}
      filter={null}
      itemToStringLabel={(p) => p.displayName}
      isItemEqualToValue={(item, selected) => item.id === selected.id}
      disabled={disabled}
      onValueChange={(next) => {
        onChange(next);
        setQuery("");
        setFailed(false);
      }}
      onInputValueChange={(next, { reason }) => {
        setQuery(next);
        // Selecting an item rewrites the input to the patient's name; that is not a new search.
        if (reason === "item-press") return;
        search(next);
      }}
      onOpenChangeComplete={(open) => {
        if (!open && value) setResults([value]);
      }}
    >
      <Combobox.InputGroup
        className={cn(
          "relative flex h-8 w-full items-center rounded-lg border border-input bg-transparent text-sm transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
          invalid && "border-destructive ring-3 ring-destructive/20 dark:border-destructive/50 dark:ring-destructive/40",
          disabled && "opacity-60",
        )}
      >
        <Combobox.Input
          id={id}
          placeholder={placeholder}
          autoComplete="off"
          aria-invalid={invalid || undefined}
          aria-required={required || undefined}
          aria-describedby={describedBy}
          className="h-full w-full rounded-lg border-0 bg-transparent pr-14 pl-2.5 text-sm outline-none placeholder:text-muted-foreground"
        />
        <div className="absolute right-0 flex h-full items-center text-muted-foreground">
          {value && (
            <Combobox.Clear
              aria-label="Clear the selected patient"
              className="flex h-full w-7 items-center justify-center rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <XIcon className="size-4" />
            </Combobox.Clear>
          )}
          <Combobox.Trigger
            aria-label="Show patient results"
            className="flex h-full w-7 items-center justify-center rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <ChevronDownIcon className="size-4" />
          </Combobox.Trigger>
        </div>
      </Combobox.InputGroup>

      <Combobox.Portal>
        <Combobox.Positioner className="z-50 outline-none" sideOffset={4}>
          <Combobox.Popup
            aria-busy={pending || undefined}
            className="max-h-[min(18rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) overflow-y-auto overscroll-contain rounded-lg bg-popover py-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          >
            <Combobox.Status>
              {status ? <div className="px-2.5 py-1.5 text-xs text-muted-foreground">{status}</div> : null}
            </Combobox.Status>
            <Combobox.List>
              {(patient: PatientOption) => (
                <Combobox.Item
                  key={patient.id}
                  value={patient}
                  className="relative flex w-full cursor-default items-center gap-1.5 rounded-md py-1.5 pr-8 pl-2.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <span className="flex flex-1 flex-wrap items-baseline gap-x-2">
                    <span>{patient.displayName}</span>
                    {patient.dateOfBirth && (
                      <span className="text-xs text-muted-foreground">born {formatDate(patient.dateOfBirth)}</span>
                    )}
                  </span>
                  <Combobox.ItemIndicator className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
                    <CheckIcon className="size-4" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
