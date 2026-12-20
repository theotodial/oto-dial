export const OTOVOICE_TOOLS = [
  {
    type: "function",
    function: {
      name: "check_calendar_availability",
      description: "Check calendar availability for a given date and timezone.",
      parameters: {
        type: "object",
        properties: {
          date: { type: "string", description: "Date to check (ISO or YYYY-MM-DD)" },
          timezone: { type: "string", description: "IANA timezone, e.g. America/New_York" },
        },
        required: ["date", "timezone"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "book_calendar_slot",
      description: "Book a calendar slot for a user.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Attendee name" },
          email: { type: "string", description: "Attendee email" },
          datetime: { type: "string", description: "ISO datetime for the slot" },
          timezone: { type: "string", description: "IANA timezone" },
          notes: { type: "string", description: "Optional notes" },
        },
        required: ["name", "email", "datetime", "timezone"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "send_email_confirmation",
      description: "Send an email confirmation message.",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "Recipient email" },
          subject: { type: "string", description: "Email subject" },
          body: { type: "string", description: "Email body" },
        },
        required: ["to", "subject", "body"],
        additionalProperties: false,
      },
    },
  },
];

const MOCK_RESULTS = {
  check_calendar_availability: (args) => ({
    available: true,
    date: args.date,
    timezone: args.timezone,
    slots: ["09:00", "10:00", "11:00", "14:00", "15:00"],
    source: "sandbox_mock",
  }),
  book_calendar_slot: (args) => ({
    bookingId: `mock_${Date.now()}`,
    status: "confirmed",
    name: args.name,
    email: args.email,
    datetime: args.datetime,
    timezone: args.timezone,
    notes: args.notes || "",
    source: "sandbox_mock",
  }),
  send_email_confirmation: (args) => ({
    messageId: `mock_${Date.now()}`,
    status: "sent",
    to: args.to,
    subject: args.subject,
    source: "sandbox_mock",
  }),
};

export function executeTool(name, args = {}, context = { testMode: true, integrations: null }) {
  const executedAt = new Date().toISOString();
  const toolDef = OTOVOICE_TOOLS.find((t) => t.function.name === name);
  if (!toolDef) {
    return { ok: false, tool: name, mode: "mock", args, result: { error: `Unknown tool: ${name}` }, executedAt };
  }

  const isLive = !context.testMode && Boolean(context.integrations?.connectors);
  const mode = isLive ? "live" : "mock";

  let result;
  if (mode === "mock" || !MOCK_RESULTS[name]) {
    result = MOCK_RESULTS[name] ? MOCK_RESULTS[name](args) : { error: "no mock implementation" };
  } else {
    result = MOCK_RESULTS[name](args);
    result.mode = "live";
    result.note = "live connector not implemented in Phase 1; returning sandbox shape";
  }

  return { ok: true, tool: name, mode, args, result, executedAt };
}
