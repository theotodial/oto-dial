export const GOOGLE_CALENDAR_SCOPES =
  "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/spreadsheets";

const TOKEN_URL = "https://oauth2.googleapis.com/token";

export function getGoogleRedirectUri() {
  return (
    process.env.GOOGLE_CALENDAR_REDIRECT_URI ||
    "https://otodial.com/api/otovoice/connectors/google-calendar/callback"
  );
}

export function buildGoogleAuthUrl(state) {
  const clientId = process.env.GOOGLE_CALENDAR_CLIENT_ID;
  const redirectUri = getGoogleRedirectUri();
  const missingEnv = [];
  if (!clientId) missingEnv.push("GOOGLE_CALENDAR_CLIENT_ID");
  if (!redirectUri) missingEnv.push("GOOGLE_CALENDAR_REDIRECT_URI");

  if (missingEnv.length) {
    return { ok: false, url: null, missingEnv };
  }

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: GOOGLE_CALENDAR_SCOPES,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    state: state || ""
  });

  const url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  return { ok: true, url, missingEnv: [] };
}

async function postForm(url, body, { fetchImpl = globalThis.fetch } = {}) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString()
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data.error_description || data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function exchangeCodeForTokens(code, { fetchImpl = globalThis.fetch } = {}) {
  const data = await postForm(
    TOKEN_URL,
    {
      code,
      client_id: process.env.GOOGLE_CALENDAR_CLIENT_ID,
      client_secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
      redirect_uri: getGoogleRedirectUri(),
      grant_type: "authorization_code"
    },
    { fetchImpl }
  );

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expiry_date: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
    token_type: data.token_type
  };
}

export async function refreshAccessToken(refreshToken, { fetchImpl = globalThis.fetch } = {}) {
  const data = await postForm(
    TOKEN_URL,
    {
      refresh_token: refreshToken,
      client_id: process.env.GOOGLE_CALENDAR_CLIENT_ID,
      client_secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
      grant_type: "refresh_token"
    },
    { fetchImpl }
  );

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? refreshToken,
    expiry_date: data.expires_in ? Date.now() + data.expires_in * 1000 : null,
    token_type: data.token_type
  };
}

export async function ensureValidAccessToken(tokens, { fetchImpl = globalThis.fetch } = {}) {
  const expiry = tokens.expiry_date ? Number(tokens.expiry_date) : 0;
  const refreshed = expiry > 0 && expiry - Date.now() <= 60000;

  let accessToken = tokens.access_token;
  let nextTokens = tokens;

  if (refreshed && tokens.refresh_token) {
    const refreshedTokens = await refreshAccessToken(tokens.refresh_token, { fetchImpl });
    accessToken = refreshedTokens.access_token;
    nextTokens = refreshedTokens;
  }

  return { accessToken, tokens: nextTokens, refreshed };
}

function dayBoundsUtc(date) {
  const [y, m, d] = String(date).split("-").map(Number);
  const startUtc = new Date(Date.UTC(y, m - 1, d, 9, 0, 0));
  const endUtc = new Date(Date.UTC(y, m - 1, d, 17, 0, 0));
  return { startUtc, endUtc };
}

function iso(d) {
  return d.toISOString();
}

export async function checkCalendarAvailability({
  tokens,
  date,
  timezone = "UTC",
  calendarId = "primary",
  fetchImpl = globalThis.fetch
} = {}) {
  const { startUtc, endUtc } = dayBoundsUtc(date);
  const { accessToken } = await ensureValidAccessToken(tokens, { fetchImpl });

  const res = await fetchImpl("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      timeMin: iso(startUtc),
      timeMax: iso(endUtc),
      timeZone: timezone,
      items: [{ id: calendarId }]
    })
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`freeBusy failed: ${res.status} ${text}`);
  }

  const data = await res.json();
  const busy =
    (data.calendars && data.calendars[calendarId] && data.calendars[calendarId].busy) || [];

  const availableSlots = [];
  const slotMs = 30 * 60 * 1000;
  let cursor = new Date(startUtc);
  const end = new Date(endUtc);

  for (const b of busy) {
    const busyStart = new Date(b.start);
    const busyEnd = new Date(b.end);
    while (cursor < busyStart && cursor.getTime() + slotMs <= end.getTime()) {
      availableSlots.push({
        start: iso(cursor),
        end: iso(new Date(cursor.getTime() + slotMs))
      });
      cursor = new Date(cursor.getTime() + slotMs);
    }
    if (busyEnd > cursor) cursor = new Date(busyEnd);
  }

  while (cursor.getTime() + slotMs <= end.getTime()) {
    availableSlots.push({
      start: iso(cursor),
      end: iso(new Date(cursor.getTime() + slotMs))
    });
    cursor = new Date(cursor.getTime() + slotMs);
  }

  return {
    ok: true,
    mode: "live",
    date,
    timezone,
    busy,
    availableSlots
  };
}

function eventPayload({ name, email, datetime, timezone, notes, durationMinutes }) {
  const start = new Date(datetime);
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
  return {
    summary: name || "Appointment",
    description: notes || "",
    start: { dateTime: start.toISOString(), timeZone: timezone },
    end: { dateTime: end.toISOString(), timeZone: timezone },
    attendees: email ? [{ email }] : []
  };
}

export async function bookCalendarSlot({
  tokens,
  name,
  email,
  datetime,
  timezone = "UTC",
  notes = "",
  durationMinutes = 30,
  calendarId = "primary",
  fetchImpl = globalThis.fetch
} = {}) {
  const { accessToken } = await ensureValidAccessToken(tokens, { fetchImpl });
  const payload = eventPayload({ name, email, datetime, timezone, notes, durationMinutes });

  const res = await fetchImpl(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    }
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`create event failed: ${res.status} ${text}`);
  }

  const data = await res.json();
  return {
    ok: true,
    mode: "live",
    eventId: data.id,
    htmlLink: data.htmlLink,
    summary: data.summary,
    start: data.start,
    end: data.end
  };
}

export async function rescheduleCalendarSlot({
  tokens,
  eventId,
  newDatetime,
  timezone = "UTC",
  notes = "",
  durationMinutes = 30,
  calendarId = "primary",
  fetchImpl = globalThis.fetch
} = {}) {
  const { accessToken } = await ensureValidAccessToken(tokens, { fetchImpl });
  const start = new Date(newDatetime);
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);

  const res = await fetchImpl(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
      calendarId
    )}/events/${encodeURIComponent(eventId)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        start: { dateTime: start.toISOString(), timeZone: timezone },
        end: { dateTime: end.toISOString(), timeZone: timezone },
        description: notes || ""
      })
    }
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`update event failed: ${res.status} ${text}`);
  }

  const data = await res.json();
  return {
    ok: true,
    mode: "live",
    eventId: data.id,
    htmlLink: data.htmlLink,
    start: data.start,
    end: data.end
  };
}
