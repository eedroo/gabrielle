import "server-only";
import { createSign } from "node:crypto";
import type { CalendarEvent } from "@/lib/availability-core";
import { feedCalendarName, icsUrl, listFeedEvents } from "@/lib/ical-feed";

/**
 * Minimal Google Calendar client (no SDK). Simplest: the calendar's secret
 * iCal address (GOOGLE_CALENDAR_ICS_URL, see ical-feed.ts) — used first when set.
 * Otherwise the Calendar API, with two ways to sign in:
 * - OAuth refresh token (preferred when set): GOOGLE_CLIENT_ID,
 *   GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, issued by a Google account that
 *   can read the availability calendar.
 * - Service account: GOOGLE_SERVICE_ACCOUNT_JSON (key file, raw JSON or base64),
 *   with the calendar shared with the service account's email.
 * Calendar: GOOGLE_AVAILABILITY_CALENDAR_ID (or GOOGLE_CALENDAR_ID).
 */
type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

const SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";
// Overridable only so the integration can be tested against a local mock.
const API = process.env.GOOGLE_CALENDAR_API_URL || "https://www.googleapis.com/calendar/v3";
const OAUTH_TOKEN_URL = process.env.GOOGLE_OAUTH_TOKEN_URL || "https://oauth2.googleapis.com/token";

export class CalendarError extends Error {}

const env = (name: string) => process.env[name]?.trim() || null;

function oauthClient() {
  const clientId = env("GOOGLE_CLIENT_ID");
  const clientSecret = env("GOOGLE_CLIENT_SECRET");
  const refreshToken = env("GOOGLE_REFRESH_TOKEN");
  return clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
}

function serviceAccount(): ServiceAccount | null {
  const raw = env("GOOGLE_SERVICE_ACCOUNT_JSON");
  if (!raw) return null;
  try {
    const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    const parsed = JSON.parse(json) as ServiceAccount;
    if (!parsed.client_email || !parsed.private_key) throw new Error();
    return parsed;
  } catch {
    throw new CalendarError("GOOGLE_SERVICE_ACCOUNT_JSON is not a valid service account key.");
  }
}

export const calendarId = () => env("GOOGLE_AVAILABILITY_CALENDAR_ID") ?? env("GOOGLE_CALENDAR_ID");

export function isCalendarConfigured(): boolean {
  return Boolean(icsUrl() || (calendarId() && (oauthClient() || env("GOOGLE_SERVICE_ACCOUNT_JSON"))));
}

let cachedToken: { value: string; expires: number } | null = null;

type TokenResponse = { access_token?: string; expires_in?: number; error?: string; error_description?: string };

/** Turns Google's sign-in errors into something the backoffice can act on. */
function signInError(data: TokenResponse, status: number, mode: "oauth" | "service"): CalendarError {
  if (mode === "oauth" && data.error === "invalid_grant") {
    return new CalendarError(
      "Google refused the refresh token: it was revoked, or it expired. Tokens from an OAuth app left in “Testing” mode expire after 7 days — publish the app (In production) and generate a new GOOGLE_REFRESH_TOKEN.",
    );
  }
  if (mode === "oauth" && data.error === "invalid_client") {
    return new CalendarError("Google did not recognise GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, or the refresh token was made with a different client.");
  }
  return new CalendarError(`Google sign-in failed: ${data.error_description ?? data.error ?? status}`);
}

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;

  let res: Response;
  let mode: "oauth" | "service";
  const oauth = oauthClient();
  if (oauth) {
    mode = "oauth";
    res = await fetch(OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        refresh_token: oauth.refreshToken,
      }),
      cache: "no-store",
    });
  } else {
    const sa = serviceAccount();
    if (!sa) throw new CalendarError("Google Calendar sign-in is not configured.");
    mode = "service";
    const now = Math.floor(Date.now() / 1000);
    const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token";
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: sa.client_email, scope: SCOPE, aud: tokenUri, iat: now, exp: now + 3600 })}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(sa.private_key, "base64url");
    res = await fetch(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
      cache: "no-store",
    });
  }

  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !data.access_token) throw signInError(data, res.status, mode);
  cachedToken = { value: data.access_token, expires: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return data.access_token;
}

async function api<T>(path: string, params?: Record<string, string>): Promise<T> {
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { authorization: `Bearer ${await accessToken()}` }, cache: "no-store" });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) {
    if (res.status === 404) {
      throw new CalendarError(
        "Calendar not found — check GOOGLE_AVAILABILITY_CALENDAR_ID, and that the calendar is shared with the Google account (or service account) the site signs in with.",
      );
    }
    if (res.status === 403 && /insufficient/i.test(data.error?.message ?? "")) {
      throw new CalendarError("The refresh token does not include calendar access. Generate it again with the scope calendar.events.readonly (or calendar.readonly).");
    }
    throw new CalendarError(`Google Calendar error (${res.status}): ${data.error?.message ?? "unknown"}`);
  }
  return data;
}

/** Events overlapping [from, to), recurring events expanded. */
export async function listEvents(from: number, to: number): Promise<CalendarEvent[]> {
  if (icsUrl()) return listFeedEvents(from, to);
  const id = calendarId();
  if (!id) throw new CalendarError("GOOGLE_CALENDAR_ID is not set.");
  const events: CalendarEvent[] = [];
  let pageToken: string | undefined;
  do {
    const page = await api<{ items?: CalendarEvent[]; nextPageToken?: string }>(`/calendars/${encodeURIComponent(id)}/events`, {
      timeMin: new Date(from).toISOString(),
      timeMax: new Date(to).toISOString(),
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "250",
      fields: "items(summary,status,start,end),nextPageToken",
      ...(pageToken ? { pageToken } : {}),
    });
    events.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return events;
}

/** Calendar name, used by the backoffice to confirm the connection. */
export async function calendarName(): Promise<string> {
  if (icsUrl()) return feedCalendarName();
  const id = calendarId();
  if (!id) throw new CalendarError("GOOGLE_CALENDAR_ID is not set.");
  const data = await api<{ summary?: string }>(`/calendars/${encodeURIComponent(id)}`);
  return data.summary ?? id;
}
