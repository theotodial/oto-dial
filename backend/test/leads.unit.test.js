/** OTO DIAL leads: phone validation, timezones, CSV / Sheets parsing, column guessing (no DB). */
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLeadPhone, timezoneForPhone, localTimeInfo, zonedWallTimeToUtc, AREA_CODE_TIMEZONES } from "../src/utils/leadPhone.js";
import { parseCsvText, googleSheetCsvUrl, guessMapping, tableToRows, parseImportSource, sanitizeCustomKey } from "../src/services/leadImportService.js";
import { isTeamSharedPath } from "../src/middleware/authenticateUser.js";

test("normalizeLeadPhone accepts US/CA formats and returns E.164", () => {
  for (const raw of ["(206) 555-0123", "206.555.0123", "+1 206 555 0123", "12065550123", "001 206 555 0123", "1.2065550123E10", "206-555-0123 ext 12"]) {
    const r = normalizeLeadPhone(raw);
    assert.equal(r.ok, true, raw);
    assert.equal(r.e164, "+12065550123");
  }
  assert.equal(normalizeLeadPhone("416 555 0199").country, "CA");
});

test("normalizeLeadPhone rejects non US/CA, premium, Caribbean and malformed numbers", () => {
  assert.equal(normalizeLeadPhone("").reason, "missing");
  assert.equal(normalizeLeadPhone("555-0123").reason, "too_short");
  assert.equal(normalizeLeadPhone("+44 20 7946 0958").ok, false);
  assert.equal(normalizeLeadPhone("+92 300 1234567").ok, false);
  assert.equal(normalizeLeadPhone("876 555 1234").reason, "not_us_ca"); // Jamaica
  assert.equal(normalizeLeadPhone("900 555 1234").reason, "blocked");
  assert.equal(normalizeLeadPhone("206 976 1234").reason, "blocked");
  assert.equal(normalizeLeadPhone("206 155 1234").reason, "invalid"); // NXX can't start with 1
  assert.equal(normalizeLeadPhone("411 555 1234").reason, "invalid"); // N11
});

test("area code timezones and local calling-hours window", () => {
  assert.equal(timezoneForPhone("+12125550100"), "America/New_York");
  assert.equal(timezoneForPhone("3125550100"), "America/Chicago");
  assert.equal(timezoneForPhone("6025550100"), "America/Phoenix");
  assert.equal(timezoneForPhone("4155550100"), "America/Los_Angeles");
  assert.equal(timezoneForPhone("6045550100"), "America/Vancouver");
  assert.equal(timezoneForPhone("8885550100"), null);
  assert.ok(Object.keys(AREA_CODE_TIMEZONES).length > 380);
  // 2027-01-05 15:00Z = 10:00 New York (inside), 07:00 LA (outside)
  const now = new Date("2027-01-05T15:00:00Z");
  assert.equal(localTimeInfo({ phone: "2125550100", now }).withinCallingHours, true);
  assert.equal(localTimeInfo({ phone: "4155550100", now }).withinCallingHours, false);
  assert.equal(localTimeInfo({ phone: "4155550100", timezone: "America/New_York", now }).withinCallingHours, true);
  assert.equal(localTimeInfo({ phone: "8885550100", now }).withinCallingHours, null);
  // 21:00 local is outside, 20:59 inside
  assert.equal(localTimeInfo({ phone: "2125550100", now: new Date("2027-01-06T02:00:00Z") }).withinCallingHours, false);
  assert.equal(localTimeInfo({ phone: "2125550100", now: new Date("2027-01-06T01:59:00Z") }).withinCallingHours, true);
});

test("zonedWallTimeToUtc handles DST and rejects bad input", () => {
  assert.equal(zonedWallTimeToUtc("2027-01-05", "09:30", "America/New_York").toISOString(), "2027-01-05T14:30:00.000Z");
  assert.equal(zonedWallTimeToUtc("2027-07-05", "09:30", "America/New_York").toISOString(), "2027-07-05T13:30:00.000Z");
  assert.equal(zonedWallTimeToUtc("2027-07-05", "09:30", "America/Phoenix").toISOString(), "2027-07-05T16:30:00.000Z");
  assert.equal(zonedWallTimeToUtc("2027-13-05", "09:30", "America/New_York"), null);
  assert.equal(zonedWallTimeToUtc("2027-01-05", "9am", "America/New_York"), null);
  assert.equal(zonedWallTimeToUtc("2027-01-05", "09:30", "Mars/Base"), null);
});

test("CSV parser handles quotes, embedded commas/newlines, BOM and semicolons", () => {
  const rows = parseCsvText('\ufeffName,Phone,Notes\r\n"Doe, Jane",(206) 555-0123,"said ""call me""\nlater"\r\nBob,2125550100,\r\n\r\n');
  assert.deepEqual(rows[0], ["Name", "Phone", "Notes"]);
  assert.deepEqual(rows[1], ["Doe, Jane", "(206) 555-0123", 'said "call me"\nlater']);
  assert.equal(rows.length, 3);
  assert.deepEqual(parseCsvText("a;b\n1;2")[1], ["1", "2"]);
  assert.deepEqual(parseCsvText("a\tb\n1\t2")[1], ["1", "2"]);
});

test("Google Sheets links become CSV export URLs; other hosts are refused", () => {
  assert.equal(googleSheetCsvUrl("https://docs.google.com/spreadsheets/d/AbC_123-x/edit#gid=42"), "https://docs.google.com/spreadsheets/d/AbC_123-x/export?format=csv&gid=42");
  assert.equal(googleSheetCsvUrl("https://docs.google.com/spreadsheets/d/AbC/edit?usp=sharing"), "https://docs.google.com/spreadsheets/d/AbC/export?format=csv");
  assert.equal(googleSheetCsvUrl("https://docs.google.com/spreadsheets/d/e/2PACX-1v/pubhtml"), "https://docs.google.com/spreadsheets/d/e/2PACX-1v/pub?output=csv");
  for (const bad of ["http://docs.google.com/spreadsheets/d/x/edit", "https://evil.example/spreadsheets/d/x", "https://docs.google.com.evil.example/spreadsheets/d/x", "http://169.254.169.254/latest", "not a url", "https://docs.google.com/document/d/x"]) {
    assert.throws(() => googleSheetCsvUrl(bad), /Google Sheets/, bad);
  }
});

test("column guessing, header de-dup and limits", () => {
  const m = guessMapping(["First Name", "Last Name", "Mobile Phone", "E-mail", "Policy Type", "City", "State", "Notes", "Age"]);
  assert.deepEqual(m, { firstName: "First Name", lastName: "Last Name", phone: "Mobile Phone", email: "E-mail", productInterest: "Policy Type", city: "City", state: "State", notes: "Notes" });
  assert.equal(guessMapping(["Full Name", "Phone Number"]).name, "Full Name");
  const t = tableToRows([["Phone", "Phone", ""], ["1", "2", "3"]]);
  assert.deepEqual(t.headers, ["Phone", "Phone (2)", "Column 3"]);
  assert.throws(() => tableToRows([["Phone"]]), /no leads/);
  assert.throws(() => tableToRows([["Phone"], ...Array.from({ length: 5001 }, () => ["2125550100"])]), /Up to 5,000/);
  assert.equal(sanitizeCustomKey("$policy.type"), "policy_type");
});

test("parseImportSource reads CSV (base64) and XLSX", async () => {
  const csv = Buffer.from("Name,Phone\nJane,2065550123\n").toString("base64");
  const a = await parseImportSource({ kind: "csv", data: csv });
  assert.deepEqual(a.headers, ["Name", "Phone"]);
  assert.equal(a.rows[0].Phone, "2065550123");
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Leads");
  ws.addRow(["Name", "Phone", "State"]);
  ws.addRow(["Jane", 2065550123, "WA"]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const b = await parseImportSource({ kind: "xlsx", data: buf.toString("base64") });
  assert.deepEqual(b.headers, ["Name", "Phone", "State"]);
  assert.equal(b.rows[0].Phone, "2065550123");
  assert.equal(b.suggestedMapping.phone, "Phone");
  await assert.rejects(parseImportSource({ kind: "xlsx", data: Buffer.from("nope").toString("base64") }), /Excel/);
  await assert.rejects(parseImportSource({ kind: "pdf", data: "" }), /CSV, Excel/);
});

test("/api/leads is a team-shared path (members act on the owner's account)", () => {
  assert.equal(isTeamSharedPath("/api/leads/"), true);
  assert.equal(isTeamSharedPath("/api/leads/callbacks/"), true);
});
