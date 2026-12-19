import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloudHealth, pushPunches, pushUsers } from "./cloud.js";
import { config, detectLanIp, deviceMqttUrl } from "./config.js";
import {
  ensureDeviceUser,
  pingDevice,
  pointDeviceMqtt,
  pullUsers,
  punchesFromMqtt,
  readMqttAddr,
} from "./device.js";
import { startMqttBroker } from "./mqtt.js";
import {
  deviceUserIdFor,
  pullClassStudents,
  supabaseConfigured,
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
let cloudOk = false;
let cloudError = "";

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

async function refreshCloud() {
  try {
    await cloudHealth();
    cloudOk = true;
    cloudError = "";
  } catch (err) {
    cloudOk = false;
    cloudError = (err as Error).message;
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
  try {
    const result = (await pushPunches(records)) as {
      ingested?: number;
    };
    note(
      "punch",
      `pushed ${records.length} record(s) to cloud · ingested ${result.ingested ?? "?"}`,
    );
  } catch (err) {
    note("punch", `cloud ingest failed: ${(err as Error).message}`);
  }
}

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/status", async (_req, res) => {
  await refreshCloud();
  res.json({
    cloudUrl: config.cloudUrl,
    cloudOk,
    cloudError,
    deviceUrl: `http://${config.deviceIp}:${config.devicePort}`,
    deviceOk,
    deviceError,
    mqttUrl: deviceMqttUrl(),
    deviceMqtt,
    lanIp: detectLanIp(),
    campusCode: config.campusCode,
    className: config.className,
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
    const campus = String(req.body?.campus || config.campusCode || "").trim();
    const className = String(req.body?.class || config.className || "").trim();
    const syncDevice = Boolean(req.body?.syncDevice);
    const roster = await pullClassStudents(campus, className);
    const deviceUsers = await pullUsers();
    const deviceById = new Map(deviceUsers.map((user) => [user.userId, user]));

    const matched = [];
    const missingOnDevice = [];
    const missingCode = [];
    for (const student of roster.students) {
      const key = deviceUserIdFor(student);
      if (!key) {
        missingCode.push({ id: student.id, name: student.name });
        continue;
      }
      const deviceUser = deviceById.get(key);
      if (deviceUser) {
        matched.push({
          studentCode: student.studentCode,
          studentId: student.id,
          deviceUserId: deviceUser.userId,
          name: student.name,
          face: deviceUser.face,
          passcode: deviceUser.passcode,
        });
        deviceById.delete(key);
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

    const cloudUsers = roster.students
      .map((student) => {
        const userId = deviceUserIdFor(student);
        if (!userId) return null;
        const deviceUser = deviceUsers.find((user) => user.userId === userId);
        return {
          userId,
          name: student.name,
          face: Boolean(deviceUser?.face),
          passcode: Boolean(deviceUser?.passcode),
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row));

    const cloud = await pushUsers(cloudUsers);
    note(
      "users",
      `${campus}/${className}: ${roster.students.length} supabase, ${matched.length} matched, ${missingOnDevice.length} missing on device`,
    );
    res.json({
      ok: true,
      source: roster.source,
      campus,
      class: className,
      matchRule: "students.student_code == VF105 userId; fallback students.id; never name",
      supabase: roster.students.length,
      device: deviceUsers.length,
      matched,
      missingOnDevice,
      missingCode,
      unmatchedDeviceUsers: [...deviceById.values()].map((user) => ({
        userId: user.userId,
        name: user.name,
      })),
      syncedMissingToDevice: syncDevice,
      cloud,
    });
  } catch (err) {
    note("users", `pull failed: ${(err as Error).message}`);
    res.status(502).json({ ok: false, error: (err as Error).message });
  }
});

await startMqttBroker((topic, payload) => {
  void handleMqtt(topic, payload);
});

try {
  await refreshDevice();
  await ensureDeviceMqtt();
} catch (err) {
  note("device", (err as Error).message);
}

await refreshCloud();
if (!cloudOk) note("cloud", cloudError);

setInterval(() => {
  void refreshDevice()
    .then(() => ensureDeviceMqtt())
    .catch((err) => note("device", (err as Error).message));
}, 30_000);

app.listen(config.httpPort, "0.0.0.0", () => {
  console.log(`attendance-local http://127.0.0.1:${config.httpPort}`);
  console.log(`MQTT for VF105: ${deviceMqttUrl()}`);
  console.log(`Cloud: ${config.cloudUrl}`);
});
