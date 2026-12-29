import "server-only";
import ICAL from "ical.js";
import type { CalendarEvent } from "@/lib/availability-core";

/**
 * Simplest calendar connection: the calendar's "Secret address in iCal format"
 * (Google Calendar → calendar settings → Integrate calendar), in
 * GOOGLE_CALENDAR_ICS_URL. No Google Cloud project or token needed.
 * Recurring events, their exceptions and time zones are expanded here.
 */
export class FeedError extends Error {}

const MAX_OCCURRENCES = 2000;
let cached: { url: string; at: number; text: string } | null = null;
const CACHE_MS = 60_000;

export const icsUrl = () => process.env.GOOGLE_CALENDAR_ICS_URL?.trim() || null;

async function feedText(): Promise<string> {
  const url = icsUrl();
  if (!url) throw new FeedError("GOOGLE_CALENDAR_ICS_URL is not set.");
  if (!/^https?:\/\//.test(url)) throw new FeedError("GOOGLE_CALENDAR_ICS_URL must be the full secret address (https://…/basic.ics).");
  if (cached && cached.url === url && Date.now() - cached.at < CACHE_MS) return cached.text;

  const res = await fetch(url, { cache: "no-store", headers: { accept: "text/calendar" } });
  if (res.status === 404 || res.status === 403) {
    throw new FeedError("Google refused the iCal address — it may have been reset. Copy the current “Secret address in iCal format” into GOOGLE_CALENDAR_ICS_URL.");
  }
  if (!res.ok) throw new FeedError(`Could not read the calendar feed (${res.status}).`);
  const text = await res.text();
  if (!text.includes("BEGIN:VCALENDAR")) {
    throw new FeedError("GOOGLE_CALENDAR_ICS_URL does not point to a calendar feed. Use the “Secret address in iCal format”, not the public or embed link.");
  }
  cached = { url, at: Date.now(), text };
  return text;
}

function parse(text: string): ICAL.Component {
  try {
    const root = new ICAL.Component(ICAL.parse(text));
    for (const tz of root.getAllSubcomponents("vtimezone")) ICAL.TimezoneService.register(tz);
    return root;
  } catch {
    throw new FeedError("The calendar feed could not be read.");
  }
}

const toEvent = (summary: string, status: string | null, start: ICAL.Time, end: ICAL.Time): CalendarEvent => ({
  summary,
  status: status === "CANCELLED" ? "cancelled" : "confirmed",
  // All-day events keep their dates; timed events become exact instants.
  start: start.isDate ? { date: start.toString() } : { dateTime: start.toJSDate().toISOString() },
  end: end.isDate ? { date: end.toString() } : { dateTime: end.toJSDate().toISOString() },
});

/** Events overlapping [from, to), recurring events expanded. */
export async function listFeedEvents(from: number, to: number): Promise<CalendarEvent[]> {
  const root = parse(await feedText());
  const events = root.getAllSubcomponents("vevent").map((v) => new ICAL.Event(v));

  // Edited single occurrences (RECURRENCE-ID) belong to their series.
  const series = new Map(events.filter((e) => !e.isRecurrenceException()).map((e) => [e.uid, e]));
  for (const e of events) if (e.isRecurrenceException()) series.get(e.uid)?.relateException(e);

  const out: CalendarEvent[] = [];
  for (const event of series.values()) {
    const status = (v: ICAL.Event) => (v.component.getFirstPropertyValue("status") as string | null)?.toUpperCase() ?? null;
    if (!event.isRecurring()) {
      const s = event.startDate.toJSDate().getTime();
      const e = (event.endDate ?? event.startDate).toJSDate().getTime();
      if (s < to && e > from) out.push(toEvent(event.summary ?? "", status(event), event.startDate, event.endDate ?? event.startDate));
      continue;
    }
    const it = event.iterator();
    for (let i = 0, next = it.next(); next && i < MAX_OCCURRENCES; i++, next = it.next()) {
      const occ = event.getOccurrenceDetails(next);
      const s = occ.startDate.toJSDate().getTime();
      if (s >= to) break;
      if (occ.endDate.toJSDate().getTime() > from) out.push(toEvent(occ.item.summary ?? "", status(occ.item), occ.startDate, occ.endDate));
    }
  }
  return out;
}

export async function feedCalendarName(): Promise<string> {
  const root = parse(await feedText());
  return (root.getFirstPropertyValue("x-wr-calname") as string | null) ?? "Availability calendar";
}
