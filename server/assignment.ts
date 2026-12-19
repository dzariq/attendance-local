import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";

export type DeviceAssignment = {
  campusCode: string;
};

const filePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "device-assignment.json",
);

let current: DeviceAssignment = {
  campusCode: config.campusCode,
};

export function loadAssignment(): DeviceAssignment {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<DeviceAssignment>;
    const campusCode = String(raw.campusCode || "").trim();
    if (campusCode) current = { campusCode };
  } catch {
    // Keep the env default until a campus is chosen in the UI.
  }
  return current;
}

export function getAssignment(): DeviceAssignment {
  return current;
}

export function saveCampus(campusCode: string): DeviceAssignment {
  current = { campusCode: campusCode.trim() };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(current, null, 2)}\n`);
  return current;
}
