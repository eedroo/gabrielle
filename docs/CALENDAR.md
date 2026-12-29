# Availability calendar (Google Calendar)

The Book Me page reads a **dedicated availability calendar**. The logic is inverted:

| In the calendar | On the website |
| --- | --- |
| An event (any title) | Gabrielle is **available** during that time |
| An event titled `Booked …` | A confirmed appointment: that time **plus 60 min before and after** is not offered |
| Nothing on a day | No times offered — the form says “Please get in touch directly” |

Other rules (`src/lib/availability.ts`): at least **1 h 30** notice, times in **Europe/Berlin**
(override with `BOOKING_TIMEZONE`), a slot is offered only if the whole requested duration
fits inside an availability event. All-day events count as available all day; back-to-back
events merge.

## Setup — pick ONE way to connect

### Option 1 (simplest): the calendar's secret iCal address

1. In Google Calendar (any account, e.g. the agency's), create a calendar such as
   “Disponibilidade – Gabrielle” and share it with Gabrielle with
   *Make changes to events*, so she adds availability from her phone. Set the calendar's
   time zone to Berlin.
2. Calendar **Settings and sharing → Integrate calendar → Secret address in iCal format**
   (ends in `/basic.ics`). Copy it.
3. Vercel → Settings → Environment Variables: `GOOGLE_CALENDAR_ICS_URL` = that address. Redeploy.

No Google Cloud project, no keys, nothing that expires. Recurring events, edited or
deleted single occurrences and time zones are handled (`src/lib/ical-feed.ts`).
The address is a password for this calendar: keep it only in Vercel. If it ever leaks,
use “Reset” next to it in Google Calendar and paste the new one.

### Option 2: Google OAuth (same client as other Onda projects)

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` and
`GOOGLE_AVAILABILITY_CALENDAR_ID`.

- The Google Cloud project must have the **Google Calendar API** enabled.
- The refresh token must come from a Google account that can see the availability
  calendar, with the scope `calendar.events.readonly` (or `calendar.readonly` / `calendar`).
  Reuse an existing token only if both are true; otherwise generate a new one
  (e.g. OAuth 2.0 Playground with “Use your own OAuth credentials”).
- The OAuth consent screen must be **In production**: tokens of apps left in *Testing*
  expire after 7 days.

### Option 3: service account

`GOOGLE_SERVICE_ACCOUNT_JSON` (the JSON key) and `GOOGLE_AVAILABILITY_CALENDAR_ID`, with the
calendar shared with the service account's email (*See all event details*).

Whichever option, after the redeploy the backoffice dashboard shows **Connected**, the
calendar's name and the number of available periods in the next 14 days — or the exact
problem to fix. If more than one option is configured, the iCal address is used.

The keys and the iCal address never reach the browser; visitors only receive which times
are free.
