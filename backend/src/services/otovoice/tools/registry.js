import { decryptSecret } from "../utils/crypto.js";
import {
  checkCalendarAvailability,
  bookCalendarSlot,
  rescheduleCalendarSlot,
} from "../connectors/googleCalendar.js";
import { sendConfirmationEmail } from "../connectors/emailSender.js";
import { executeTransferCall, executeSendDtmf } from "./telephony.js";

export function buildCallDateContext(timezone = "America/New_York", now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const dateParts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const timeParts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type) => dateParts.find((p) => p.type === type)?.value;
  const getTime = (type) => timeParts.find((p) => p.type === type)?.value;
  const dayOfWeek = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
  }).format(date);

  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = getTime("hour");
  const minute = getTime("minute");
  const second = getTime("second");

  const date_time = `${year}-${month}-${day} ${hour}:${minute}:${second}`;
  const current_date = `${year}-${month}-${day}`;
  const systemContextLine = `Current date/time: ${date_time} (${timezone}), ${dayOfWeek}.`;

  return {
    date_time,
    current_date,
    day_of_week: dayOfWeek,
    timezone,
    systemContextLine,
  };
}

export const OTOVOICE_TOOLS = [
  {
    type: "function",
    function: {
      name: "check_calendar_availability",
      description: "Check available calendar slots for a given date range.",
      parameters: {
        type: "object",
        properties: {
          startDateTime: { type: "string", description: "ISO start datetime" },
          endDateTime: { type: "string", description: "ISO end datetime" },
          timezone: { type: "string", description: "IANA timezone" },
        },
        required: ["startDateTime", "endDateTime"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "book_calendar_slot",
      description: "Book a calendar slot.",
      parameters: {
        type: "object",
        properties: {
          startDateTime: { type: "string" },
          endDateTime: { type: "string" },
          summary: { type: "string" },
          attendeeEmail: { type: "string" },
        },
        required: ["startDateTime", "endDateTime"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reschedule_calendar_slot",
      description: "Reschedule an existing calendar event.",
      parameters: {
        type: "object",
        properties: {
          eventId: { type: "string" },
          newStartDateTime: { type: "string" },
          newEndDateTime: { type: "string" },
        },
        required: ["eventId", "newStartDateTime", "newEndDateTime"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "send_email_confirmation",
      description: "Send an email confirmation to a recipient.",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string" },
          subject: { type: "string" },
          body: { type: "string" },
        },
        required: ["to", "subject", "body"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "transfer_call",
      description: "Transfer the call to another destination.",
      parameters: {
        type: "object",
        properties: {
          destination: {
            type: "string",
            description: "Phone number or extension to transfer to",
          },
          mode: {
            type: "string",
            enum: ["cold", "warm"],
            description: "Transfer mode: cold (blind) or warm (announced)",
          },
          context_summary: {
            type: "string",
            description: "Summary for warm transfer announcement",
          },
        },
        required: ["destination"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "send_dtmf",
      description: "Send DTMF keypad tones 0-9, *, # for IVR navigation",
      parameters: {
        type: "object",
        properties: {
          digits: {
            type: "string",
            description: "DTMF digits to send (0-9, *, #, w, W)",
          },
        },
        required: ["digits"],
      },
    },
  },
];

export async function executeTool(
  name,
  args = {},
  context = { testMode: true, integrations: null, fetchImpl: undefined }
) {
  const executedAt = new Date().toISOString();
  const testMode = context.testMode !== false;
  const integrations = context.integrations || null;

  const mock = (result) => ({
    ok: true,
    tool: name,
    mode: "mock",
    args,
    result,
    executedAt,
  });

  const live = (result) => ({
    ok: true,
    tool: name,
    mode: "live",
    args,
    result,
    executedAt,
  });

  try {
    switch (name) {
      case "check_calendar_availability": {
        if (!testMode && integrations) {
          const cal = integrations.connectors?.googleCalendar;
          if (cal?.enabled && cal.credentials) {
            const result = await checkCalendarAvailability(args);
            return live(result);
          }
        }
        return mock({
          available: true,
          slots: ["09:00", "10:00", "11:00"],
          message: "Mock availability retrieved.",
        });
      }
      case "book_calendar_slot": {
        if (!testMode && integrations) {
          const cal = integrations.connectors?.googleCalendar;
          if (cal?.enabled && cal.credentials) {
            const result = await bookCalendarSlot(args);
            return live(result);
          }
        }
        return mock({
          booked: true,
          eventId: "mock_event_123",
          message: "Mock booking created.",
        });
      }
      case "reschedule_calendar_slot": {
        if (!testMode && integrations) {
          const cal = integrations.connectors?.googleCalendar;
          if (cal?.enabled && cal.credentials) {
            const result = await rescheduleCalendarSlot(args);
            return live(result);
          }
        }
        return mock({
          rescheduled: true,
          eventId: args.eventId || "mock_event_123",
          message: "Mock reschedule completed.",
        });
      }
      case "send_email_confirmation": {
        if (!testMode && integrations) {
          const email = integrations.connectors?.email;
          if (email?.enabled && email.encryptedCredentials) {
            const result = await sendConfirmationEmail({
              to: args.to,
              subject: args.subject,
              body: args.body,
              integration: integrations,
              decryptSecretFn: decryptSecret,
            });
            return live(result);
          }
        }
        return mock({
          sent: false,
          messageId: null,
          message: "Mock email confirmation simulated.",
        });
      }
      case "transfer_call": {
        const result = await executeTransferCall({
          destination: args.destination,
          mode: args.mode,
          context_summary: args.context_summary,
          fsUuid: context.fsUuid,
          eslApi: context.eslApi,
          synthesizeFn: context.synthesizeFn,
          testMode: context.testMode,
        });
        return { ...result, tool: name, args, executedAt };
      }
      case "send_dtmf": {
        const result = await executeSendDtmf({
          digits: args.digits,
          fsUuid: context.fsUuid,
          eslApi: context.eslApi,
          testMode: context.testMode,
        });
        return { ...result, tool: name, args, executedAt };
      }
      default:
        return {
          ok: false,
          tool: name,
          mode: "mock",
          args,
          result: { error: `Unknown tool: ${name}` },
          executedAt,
        };
    }
  } catch (err) {
    return {
      ok: false,
      tool: name,
      mode: testMode ? "mock" : "live",
      args,
      result: { error: err.message },
      executedAt,
    };
  }
}
