import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, detectLanIp, deviceMqttUrl } from "./config.js";
import {
  getAssignment,
  loadAssignment,
  saveAssignment,
  saveCampus,
} from "./assignment.js";
import {
  deviceMatchKeys,
  ensureDeviceUser,
  getDeviceUser,
  pingDevice,
  pointDeviceMqtt,
  pullUsers,
  punchesFromMqtt,
  readMqttAddr,
} from "./device.js";
import { startMqttBroker } from "./mqtt.js";
import {
  deviceUserIdFor,
  listActiveStudents,
  listCampuses,
  listClasses,
  pullClassStudents,
  recordAttendancePunch,
  supabaseConfigured,
  supabaseHealth,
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
let supabaseOk = false;
let supabaseError = "";

async function refreshDevice() {
  try {
    const ping = await pingDevice();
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

async function handleMqtt(topic: string, payload: Buffer) {
  if (!topic.endsWith("/access") && topic !== "access") return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
  } catch {
    note("mqtt", `non-json on ${topic}`);
    return;
  }
  const records = punchesFromMqtt(parsed);
  if (records.length === 0) {
    note("mqtt", `access event with no successful user on ${topic}`);
    return;
  }
  for (const record of records) {
    try {
      const deviceUser = await getDeviceUser(record.userId).catch(() => null);
      const result = await recordAttendancePunch({
        ...record,
        matchKeys: deviceUser ? deviceMatchKeys(deviceUser) : [record.userId],
      });
      if (!result.matched) {
        note(
          "punch",
          `no Supabase student for device user ${record.userId}; attendance not written`,
        );
        continue;
      }
      note(
        "punch",
        `${result.studentCode || record.userId} ${result.date} ${result.action} (${result.status})`,
      );
    } catch (err) {
      note("punch", `Supabase attendance write failed: ${(err as Error).message}`);
    }
  }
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
    campusCode: getAssignment().campusCode,
    className: getAssignment().className,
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

app.post("/users/pull", async (req, res) => {
  try {
    const assignment = getAssignment();
    const campus = String(req.body?.campus || assignment.campusCode || "").trim();
    const className = String(req.body?.class || assignment.className || "").trim();
    const syncDevice = Boolean(req.body?.syncDevice);
    const roster = await pullClassStudents(campus, className);
    const deviceUsers = await pullUsers();
    const deviceByKey = new Map<string, (typeof deviceUsers)[number]>();
    for (const user of deviceUsers) {
      for (const key of deviceMatchKeys(user)) {
        if (!deviceByKey.has(key)) deviceByKey.set(key, user);
      }
    }

    const matched = [];
    const missingOnDevice = [];
    const missingCode = [];
    const matchedUserIds = new Set<string>();
    for (const student of roster.students) {
      const key = deviceUserIdFor(student);
      if (!key) {
        missingCode.push({ id: student.id, name: student.name });
        continue;
      }
      const deviceUser =
        deviceByKey.get(key) ||
        (student.id ? deviceByKey.get(student.id) : undefined);
      if (deviceUser) {
        matchedUserIds.add(deviceUser.userId);
        matched.push({
          studentCode: student.studentCode,
          studentId: student.id,
          deviceUserId: deviceUser.userId,
          idCard: deviceUser.idCard || null,
          matchedOn: deviceUser.userId === key ? "userId" : "idCard",
          name: student.name,
          face: deviceUser.face,
          passcode: deviceUser.passcode,
        });
      } else {
        missingOnDevice.push({
          studentCode: student.studentCode,
          studentId: student.id,
          deviceUserId: key,
          name: student.name,
        });
        if (syncDevice) {
          await ensureDeviceUser(key, student.name);
        }
      }
    }

    note(
      "users",
      `refreshed ${campus}/${className}: ${roster.students.length} supabase, ${deviceUsers.length} device users, ${matched.length} matched, ${missingOnDevice.length} missing on device`,
    );
    res.json({
      ok: true,
      source: roster.source,
      campus,
      class: className,
      matchRule: "students.student_code == VF105 userId or extra.idCard; fallback students.id; never name",
      supabase: roster.students.length,
      device: deviceUsers.length,
      matched,
      missingOnDevice,
      missingCode,
      unmatchedDeviceUsers: deviceUsers
        .filter((user) => !matchedUserIds.has(user.userId))
        .map((user) => ({
          userId: user.userId,
          idCard: user.idCard || null,
          name: user.name,
        })),
      syncedMissingToDevice: syncDevice,
    });
  } catch (err) {
    note("users", `pull failed: ${(err as Error).message}`);
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.get("/api/campuses", async (_req, res) => {
  try {
    const campuses = await listCampuses();
    res.json({ ok: true, selected: getAssignment().campusCode, campuses });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.post("/api/campus", async (req, res) => {
  try {
    const campusCode = String(req.body?.campusCode || "").trim();
    const campuses = await listCampuses();
    if (!campuses.some((campus) => campus.campusCode === campusCode)) {
      res.status(400).json({ ok: false, error: "Campus not found in Supabase" });
      return;
    }
    const assignment = saveCampus(campusCode);
    note("campus", `selected campus ${campusCode}`);
    res.json({ ok: true, assignment });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.get("/api/classes", async (_req, res) => {
  try {
    const campusCode = getAssignment().campusCode;
    const classes = (await listClasses()).filter(
      (row) => !campusCode || row.campusCode === campusCode,
    );
    res.json({ ok: true, assignment: getAssignment(), classes });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.post("/api/classes/assign", async (req, res) => {
  try {
    const campusCode = String(req.body?.campusCode || "").trim();
    const className = String(req.body?.className || "").trim();
    if (!campusCode || !className) {
      res.status(400).json({ ok: false, error: "campusCode and className are required" });
      return;
    }
    const classes = await listClasses();
    const found = classes.find(
      (row) => row.campusCode === campusCode && row.className === className,
    );
    if (!found) {
      res.status(404).json({ ok: false, error: "Class not found in Supabase" });
      return;
    }
    const assignment = saveAssignment({ campusCode, className });
    note("class", `assigned VF105 to ${campusCode}/${className}`);
    res.json({ ok: true, assignment });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

app.get("/api/students", async (_req, res) => {
  try {
    const campusCode = getAssignment().campusCode;
    const students = (await listActiveStudents()).filter(
      (student) => !campusCode || student.campusCode === campusCode,
    );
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
      });
      groups.set(groupKey, group);
    }
    res.json({
      ok: true,
      assignment: getAssignment(),
      deviceUsers: deviceUsers.length,
      groups: [...groups.values()],
    });
  } catch (err) {
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

loadAssignment();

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
  console.log("Students and attendance: Supabase");
});
