import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type PunchOutcome = "pending" | "saved" | "unmatched" | "blocked" | "failed";

export type PunchLogEntry = {
  id: string;
  recognizedAt: string;
  userId: string;
  name: string;
  idCard: string;
  modality: string;
  campusCode: string;
  outcome: PunchOutcome;
  reason: string;
};

const MAX_ENTRIES = 2000;
const filePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "punch-log.json",
);

const entries = new Map<string, PunchLogEntry>();

export function loadPunchLog() {
  try {
    const rows = JSON.parse(fs.readFileSync(filePath, "utf8")) as PunchLogEntry[];
    for (const row of rows) {
      if (!row?.id) continue;
      entries.set(
        row.id,
        row.outcome === "pending"
          ? { ...row, outcome: "failed", reason: "Gateway stopped before Supabase answered" }
          : row,
      );
    }
  } catch {
    // Start empty until the first punch arrives.
  }
}

function persist() {
  const rows = sortedEntries();
  for (const row of rows.slice(MAX_ENTRIES)) entries.delete(row.id);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(rows.slice(0, MAX_ENTRIES), null, 2)}\n`);
  fs.renameSync(tmp, filePath);
}

function sortedEntries(): PunchLogEntry[] {
  return [...entries.values()].sort((a, b) => b.recognizedAt.localeCompare(a.recognizedAt));
}

export function listPunchLog(limit = 200): { total: number; rows: PunchLogEntry[] } {
  return { total: entries.size, rows: sortedEntries().slice(0, limit) };
}

export function getPunchLogEntry(id: string): PunchLogEntry | undefined {
  return entries.get(id);
}

export function savePunchLogEntry(entry: PunchLogEntry) {
  const previous = entries.get(entry.id);
  if (previous && JSON.stringify(previous) === JSON.stringify(entry)) return;
  entries.set(entry.id, entry);
  try {
    persist();
  } catch (err) {
    if (previous) entries.set(entry.id, previous);
    else entries.delete(entry.id);
    throw err;
  }
}

/** Map a Supabase write error to a log outcome and a readable reason. */
export function describeWriteError(message: string): { outcome: PunchOutcome; reason: string } {
  const calendar = message.match(/(WEEKEND_BLOCKED|HOLIDAY_BLOCKED|FUTURE_DATE_BLOCKED):\s*([^"\\]*)/);
  if (calendar) return { outcome: "blocked", reason: calendar[2].trim() || calendar[1] };
  return { outcome: "failed", reason: message.slice(0, 200) };
}
