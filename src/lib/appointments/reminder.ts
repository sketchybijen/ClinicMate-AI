/**
 * The reminder wording. Fixed text with the appointment's date, time and place only: no treatment,
 * no clinical detail, no prices. Times are always shown in UK time.
 */
export interface ReminderPlan {
  first_name: string | null;
  starts_at: string;
  location_name: string;
  location_phone: string | null;
  practice_name: string;
}

const TZ = "Europe/London";

export function formatAppointmentTime(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  return {
    date: new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(d),
    time: new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(d),
  };
}

export function buildReminderText(plan: ReminderPlan): string {
  const { date, time } = formatAppointmentTime(plan.starts_at);
  const name = plan.first_name?.trim();
  const place = plan.location_name && plan.location_name !== plan.practice_name ? `${plan.practice_name} (${plan.location_name})` : plan.practice_name;
  const change = plan.location_phone ? `please call us on ${plan.location_phone} or reply to this message` : "please reply to this message";
  return `Hello${name ? ` ${name}` : ""}, this is a reminder of your appointment at ${place} on ${date} at ${time}. If you need to change or cancel it, ${change}. Reply STOP to stop receiving messages.`;
}
