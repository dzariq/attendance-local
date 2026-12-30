import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, detectLanIp, deviceMqttUrl } from "./config.js";
import {
  getDeviceAddress,
  loadDeviceAddress,
  parseDeviceAddress,
  saveDeviceAddress,
  type DeviceAddress,
} from "./device-address.js";
import {
  deviceMatchKeys,
  getDeviceUser,
  pingDevice,
  pointDeviceMqtt,
  pullStoredPunches,
  pullUsers,
  punchesFromMqtt,
  readMqttAddr,
  testDeviceAddress,
  type DevicePunch,
} from "./device.js";
import {
  getPunchLogEntry,
  listPunchLog,
  loadPunchLog,
  savePunchLogEntry,
  type PunchLogEntry,
  SETTLED_OUTCOMES,
} from "./punch-log.js";
import { publishMqtt, startMqttBroker } from "./mqtt.js";
import {
  deviceUserIdFor,
  listActiveStudents,
  listAttendance,
  listClasses,
  schoolDate,
  supabaseConfigured,
  supabaseHealth,
  type DeviceSyncStatus,
} from "./supabase.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type EventRow = { at: string; kind: string; detail: string };
const events: EventRow[] = [];

function note(kind: string, detail: string) {
  const row = { at: new Date().toISOString(), kind, detail };
  events.unshift(row);
  if (events.length > 40) events.pop();
  console.log(`[${kind}] ${detail}`);
}

let deviceOk = false;
let deviceError = "";
let deviceMqtt = "";
let deviceSerialNo = "";
let supabaseOk = false;
let supabaseError = "";

async function refreshDevice() {
  try {
    const ping = await pingDevice();
    deviceSerialNo = ping.sn || deviceSerialNo;
    deviceOk = true;
    deviceError = "";
    deviceMqtt = await readMqttAddr().catch(() => deviceMqtt);
    return ping;
  } catch (err) {
    deviceOk = false;
    deviceError = (err as Error).message;
    throw err;
  }
}

async function refreshSupabase() {
  try {
    await supabaseHealth();
    supabaseOk = true;
    supabaseError = "";
  } catch (err) {
    supabaseOk = false;
    supabaseError = (err as Error).message;
  }
}

async function ensureDeviceMqtt() {
  const wanted = deviceMqttUrl();
  const current = await readMqttAddr();
  deviceMqtt = current;
  if (current !== wanted) {
    await pointDeviceMqtt(wanted);
    deviceMqtt = wanted;
    note("mqtt", `pointed VF105 at ${wanted} (was ${current || "unset"})`);
  }
}

const punchesInFlight = new Set<string>();

/** Returns true once the punch is stored in the local log. */
async function handlePunch(record: DevicePunch, deviceSerial: string): Promise<boolean> {
  const id = `${deviceSerial}:${record.id || `${record.userId}@${record.recognizedAt}`}`;
  if (punchesInFlight.has(id)) return false;
  const previous = getPunchLogEntry(id);
  if (previous && SETTLED_OUTCOMES.has(previous.outcome)) return true;
  punchesInFlight.add(id);
  try {
    let lookupError = "";
    const deviceUser = await getDeviceUser(record.userId).catch((err: Error) => {
      lookupError = err.message;
      return null;
    });
    const entry: PunchLogEntry = {
      id,
      recognizedAt: record.recognizedAt,
      userId: record.userId,
      name: deviceUser?.name || record.name || record.userId,
      idCard: deviceUser?.idCard || "",
      modality: record.modality,
      outcome: lookupError ? "failed" : "local",
      reason: lookupError
        ? `Could not read the device user: ${lookupError}`
        : "Staff attendance is not connected yet",
    };
    savePunchLogEntry(entry);
    note("punch", `${entry.name} ${entry.idCard || entry.userId} ${entry.recognizedAt} ${entry.outcome}`);
    return entry.outcome === "local";
  } catch (err) {
    note("punch", `could not save local punch log: ${(err as Error).message}`);
    return false;
  } finally {
    punchesInFlight.delete(id);
  }
}

async function importStoredPunches() {
  const ping = await pingDevice();
  const stored = await pullStoredPunches();
  for (const record of stored) {
    if (getPunchLogEntry(`${ping.sn}:${record.id}`)) continue;
    await handlePunch(record, ping.sn);
  }
}

/** Tell the device it can delete this access record. */
async function acknowledgeAccess(topic: string, event: Record<string, unknown>) {
  const suffix = "access_device/v2/event/access";
  const serialNo = event.serialNo != null ? String(event.serialNo) : "";
  const uuid = event.uuid != null ? String(event.uuid) : "";
  const deviceSn = deviceSerialNo || uuid;
  if (!topic.endsWith(suffix) || !serialNo || !deviceSn) return;
  const prefix = topic.slice(0, -suffix.length);
  try {
    await publishMqtt(`${prefix}access_device/v2/event/${deviceSn}/access_reply`, {
      serialNo,
      uuid: uuid || deviceSn,
      sign: "",
      code: "000000",
      time: Math.floor(Date.now() / 1000),
    });
  } catch (err) {
    note("mqtt", `could not acknowledge access event ${serialNo}: ${(err as Error).message}`);
  }
}

async function handleMqtt(topic: string, payload: Buffer) {
  if (!topic.endsWith("/access") && topic !== "access") return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
  } catch {
    note("mqtt", `non-json on ${topic}`);
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  const records = punchesFromMqtt(parsed);
  if (records.length === 0) {
    note("mqtt", `access event with no successful user on ${topic}`);
    if (Array.isArray(parsed.data) && parsed.data.length > 0) await acknowledgeAccess(topic, parsed);
    return;
  }
  const deviceSerial = String(parsed.uuid || "");
  let settled = true;
  for (const record of records) {
    if (!(await handlePunch(record, deviceSerial))) settled = false;
  }
  if (settled) await acknowledgeAccess(topic, parsed);
}

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.use(express.static(path.join(__dirname, "..", "public")));
app.get("/classes", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "classes.html"));
});
app.get("/students", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "students.html"));
});

app.get("/attendance", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "attendance.html"));
});

app.get("/api/punch-log", (_req, res) => {
  res.json({ ok: true, ...listPunchLog() });
});

app.get("/api/attendance", async (req, res) => {
  const date = String(req.query.date || schoolDate(new Date().toISOString()));
  const parsed = new Date(`${date}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    res.status(400).json({ ok: false, error: "Choose a valid date" });
    return;
  }
  try {
    const rows = await listAttendance(date);
    res.json({ ok: true, date, rows });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.get("/device", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "device.html"));
});

app.get("/api/device-address", (_req, res) => {
  res.json({ ok: true, address: getDeviceAddress(), deviceOk, deviceError });
});

function readAddressBody(body: unknown, res: express.Response): DeviceAddress | null {
  try {
    return parseDeviceAddress((body || {}) as Record<string, unknown>);
  } catch (err) {
    res.status(400).json({ ok: false, error: (err as Error).message });
    return null;
  }
}

app.post("/api/device-address/test", async (req, res) => {
  const address = readAddressBody(req.body, res);
  if (!address) return;
  try {
    const device = await testDeviceAddress(address.ip, address.port);
    res.json({ ok: true, address, ...device });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.post("/api/device-address", async (req, res) => {
  const address = readAddressBody(req.body, res);
  if (!address) return;
  const saved = saveDeviceAddress(address);
  deviceMqtt = "";
  deviceSerialNo = "";
  note("device", `device address saved as ${saved.ip}:${saved.port}`);
  try {
    await refreshDevice();
    await ensureDeviceMqtt();
  } catch (err) {
    note("device", (err as Error).message);
  }
  res.json({ ok: true, address: saved, deviceOk, deviceError });
});

app.get("/status", async (_req, res) => {
  await refreshSupabase();
  res.json({
    supabaseOk,
    supabaseError,
    deviceUrl: `http://${config.deviceIp}:${config.devicePort}`,
    deviceOk,
    deviceError,
    mqttUrl: deviceMqttUrl(),
    deviceMqtt,
    lanIp: detectLanIp(),
    supabaseConfigured: supabaseConfigured(),
    events,
  });
});

app.post("/device/ping", async (_req, res) => {
  try {
    const ping = await refreshDevice();
    res.json({ ok: true, ...ping, mqtt: deviceMqtt });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.post("/device/mqtt", async (_req, res) => {
  try {
    await ensureDeviceMqtt();
    res.json({ ok: true, mqttUrl: deviceMqttUrl(), deviceMqtt });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.get("/api/classes", async (_req, res) => {
  try {
    const classes = await listClasses();
    res.json({ ok: true, classes });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.get("/api/students", async (_req, res) => {
  try {
    const students = await listActiveStudents();
    const deviceUsers = await pullUsers();
    const deviceByKey = new Map<string, (typeof deviceUsers)[number]>();
    for (const user of deviceUsers) {
      for (const key of deviceMatchKeys(user)) {
        if (!deviceByKey.has(key)) deviceByKey.set(key, user);
      }
    }
    const groups = new Map<string, {
      campusCode: string;
      className: string;
      students: Array<{
        studentCode: string | null;
        name: string;
        yearLevel: string;
        onDevice: boolean;
        matchedOn: string | null;
        deviceSyncStatus: DeviceSyncStatus;
      }>;
    }>();
    for (const student of students) {
      const campusCode = student.campusCode || "";
      const className = student.className;
      const groupKey = `${campusCode}/${className}`;
      const group = groups.get(groupKey) || { campusCode, className, students: [] };
      const key = deviceUserIdFor(student);
      const deviceUser =
        (key ? deviceByKey.get(key) : undefined) || deviceByKey.get(student.id);
      const deviceSyncStatus: DeviceSyncStatus = deviceUser ? "on_device" : "missing";
      group.students.push({
        studentCode: student.studentCode,
        name: student.name,
        yearLevel: student.yearLevel,
        onDevice: Boolean(deviceUser),
        matchedOn: deviceUser
          ? deviceUser.userId === key
            ? "userId"
            : "idCard"
          : null,
        deviceSyncStatus,
      });
      groups.set(groupKey, group);
    }
    res.json({
      ok: true,
      deviceUsers: deviceUsers.length,
      groups: [...groups.values()],
    });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

loadDeviceAddress();
loadPunchLog();

await startMqttBroker((topic, payload) => {
  void handleMqtt(topic, payload);
});

try {
  await refreshDevice();
  await ensureDeviceMqtt();
} catch (err) {
  note("device", (err as Error).message);
}

await refreshSupabase();
if (!supabaseOk) note("supabase", supabaseError);

setInterval(() => {
  void refreshDevice()
    .then(() => ensureDeviceMqtt())
    .catch((err) => note("device", (err as Error).message));
}, 30_000);

app.listen(config.httpPort, "0.0.0.0", () => {
  console.log(`attendance-local http://127.0.0.1:${config.httpPort}`);
  console.log(`MQTT for VF105: ${deviceMqttUrl()}`);
  console.log("Device punches: data/punch-log.json");
  void importStoredPunches().catch((err) =>
    note("punch", `could not read stored device punches: ${(err as Error).message}`),
  );
});
