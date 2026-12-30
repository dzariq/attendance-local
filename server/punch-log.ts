import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type PunchOutcome = "pending" | "local" | "saved" | "unmatched" | "blocked" | "failed";

/** Outcomes that are final. saved, unmatched and blocked remain on older entries. */
export const SETTLED_OUTCOMES = new Set<PunchOutcome>(["local", "saved", "unmatched", "blocked"]);

export type PunchLogEntry = {
  id: string;
  recognizedAt: string;
  userId: string;
  name: string;
  idCard: string;
  modality: string;
  campusCode?: string;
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
          ? { ...row, outcome: "failed", reason: "Gateway stopped before this punch was processed" }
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

export type DayCheckIn = {
  userId: string;
  name: string;
  idCard: string;
  firstAt: string;
};

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kuala_Lumpur",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function malaysiaDay(iso: string): string {
  return dayFormat.format(new Date(iso));
}

/**
 * First check-in of each person on each day of a month (YYYY-MM, Malaysia time).
 * Later punches that day are ignored. Name and Id number come from the person's
 * latest punch that day, so renamed or deleted users still show.
 * A punch whose device-user lookup failed still counts as a check-in.
 */
export function monthlyCheckIns(month: string): Record<string, DayCheckIn[]> {
  const inMonth = [...entries.values()]
    .filter((entry) => entry.outcome !== "pending")
    .filter((entry) => malaysiaDay(entry.recognizedAt).startsWith(`${month}-`))
    .sort((a, b) => a.recognizedAt.localeCompare(b.recognizedAt));
  const days: Record<string, Map<string, DayCheckIn>> = {};
  for (const entry of inMonth) {
    const day = malaysiaDay(entry.recognizedAt);
    const people = (days[day] ||= new Map());
    const existing = people.get(entry.userId);
    if (existing) {
      existing.name = entry.name || existing.name;
      existing.idCard = entry.idCard || existing.idCard;
    } else {
      people.set(entry.userId, {
        userId: entry.userId,
        name: entry.name || entry.userId,
        idCard: entry.idCard || "",
        firstAt: entry.recognizedAt,
      });
    }
  }
  return Object.fromEntries(
    Object.entries(days).map(([day, people]) => [
      day,
      [...people.values()].sort((a, b) => a.firstAt.localeCompare(b.firstAt)),
    ]),
  );
}
