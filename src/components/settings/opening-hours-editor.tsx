"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { DAYS, type OpeningHours } from "@/lib/validation/practice";

const LABELS: Record<(typeof DAYS)[number], string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday",
};

interface Props {
  value: OpeningHours;
  onChange: (next: OpeningHours) => void;
}

/** Weekly opening-hours editor. Days left unset are treated as "not specified", not closed. */
export function OpeningHoursEditor({ value, onChange }: Props) {
  function setDay(day: (typeof DAYS)[number], next: OpeningHours[typeof day]) {
    onChange({ ...value, [day]: next });
  }

  return (
    <div className="space-y-2">
      {DAYS.map((day) => {
        const hours = value[day];
        const open = hours && !("closed" in hours);
        return (
          <div key={day} className="grid grid-cols-[110px_1fr] items-center gap-3 sm:grid-cols-[110px_auto_1fr]">
            <span className="text-sm font-medium">{LABELS[day]}</span>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <Checkbox
                checked={Boolean(open)}
                onCheckedChange={(checked) =>
                  setDay(day, checked ? { open: "09:00", close: "17:00" } : { closed: true })
                }
                aria-label={`${LABELS[day]} open`}
              />
              {open ? "Open" : "Closed"}
            </label>
            {open && hours && "open" in hours ? (
              <div className="col-span-2 flex items-center gap-2 sm:col-span-1">
                <Input
                  type="time"
                  value={hours.open}
                  onChange={(e) => setDay(day, { open: e.target.value, close: hours.close })}
                  className="w-32"
                  aria-label={`${LABELS[day]} opening time`}
                />
                <span className="text-muted-foreground">to</span>
                <Input
                  type="time"
                  value={hours.close}
                  onChange={(e) => setDay(day, { open: hours.open, close: e.target.value })}
                  className="w-32"
                  aria-label={`${LABELS[day]} closing time`}
                />
              </div>
            ) : (
              <span />
            )}
          </div>
        );
      })}
    </div>
  );
}
