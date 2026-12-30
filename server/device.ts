import { config } from "./config.js";

export type DeviceUser = {
  userId: string;
  name: string;
  idCard: string;
  face: boolean;
  passcode: boolean;
};

/** Device UI "Id number" is stored in extra.idCard. extra may arrive as an object or JSON text. */
export function idCardFromExtra(extra: unknown): string {
  let value = extra;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return "";
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      return "";
    }
  }
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  const raw = record.idCard ?? record.idNumber ?? record.idNo;
  return raw == null ? "" : String(raw).trim();
}

export type DevicePunch = {
  id?: string;
  userId: string;
  name: string;
  recognizedAt: string;
  modality: string;
  success: boolean;
};

type Envelope = {
  code?: number;
  message?: string;
  data?: unknown;
};

let cachedToken: { token: string; expiresAt: number; base: string } | null = null;

function baseUrl(): string {
  return `http://${config.deviceIp}:${config.devicePort}`;
}

async function rawFetch(
  path: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs = 8_000, ...rest } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${baseUrl()}${path}`, { ...rest, signal: controller.signal });
  } catch (err) {
    const aborted = (err as Error)?.name === "AbortError";
    throw new Error(
      aborted
        ? `Device timed out at ${baseUrl()}`
        : `Device unreachable at ${baseUrl()}: ${(err as Error).message}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function parseEnvelope(res: Response): Promise<Envelope> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Envelope;
  } catch {
    throw new Error(`Non-JSON response from device (${res.status})`);
  }
}

async function login(force = false): Promise<string> {
  const base = baseUrl();
  if (!force && cachedToken && cachedToken.base === base && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.token;
  }
  const res = await rawFetch("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userPassword: config.devicePassword }),
  });
  const envelope = await parseEnvelope(res);
  if (envelope.code !== 200) {
    throw new Error(
      envelope.code === 403 || envelope.code === 401
        ? `Device login rejected for ${baseUrl()}`
        : envelope.message || `Login failed (code ${envelope.code})`,
    );
  }
  const token = String(
    (envelope.data as { accessToken?: string } | null)?.accessToken || "",
  );
  if (!token) throw new Error("Login succeeded but no accessToken returned");
  cachedToken = { token, expiresAt: Date.now() + 20 * 60 * 60 * 1000, base };
  return token;
}

async function authedPost(path: string, data: unknown): Promise<Envelope> {
  const attempt = async (force: boolean) => {
    const token = await login(force);
    const res = await rawFetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: token,
      },
      body: JSON.stringify({ data }),
      timeoutMs: 15_000,
    });
    return parseEnvelope(res);
  };
  let envelope = await attempt(false);
  if (envelope.code === 401) {
    cachedToken = null;
    envelope = await attempt(true);
  }
  if (envelope.code !== 200) {
    throw new Error(envelope.message || `Device ${path} returned code ${envelope.code}`);
  }
  return envelope;
}

/** Like authedPost, but returns the envelope so callers can read per-item errors. */
async function authedWrite(path: string, data: unknown): Promise<Envelope> {
  const send = async (force: boolean) => {
    const token = await login(force);
    const res = await rawFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: token },
      body: JSON.stringify({ data }),
      timeoutMs: 20_000,
    });
    return parseEnvelope(res);
  };
  const envelope = await send(false);
  return envelope.code === 401 ? send(true) : envelope;
}

export async function pingDevice(): Promise<{ sn: string; model: string }> {
  try {
    const cfg = await authedPost("/getConfig", "sys");
    const data = (cfg.data || {}) as Record<string, unknown>;
    const sys = (data.sys as Record<string, unknown> | undefined) || data;
    return {
      sn: String(sys.sn || ""),
      model: String(sys.model || data.model || ""),
    };
  } catch {
    const res = await rawFetch("/getPublicConfig", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      timeoutMs: 5_000,
    });
    const envelope = await parseEnvelope(res);
    if (envelope.code !== 200) {
      throw new Error(envelope.message || "Public config probe failed");
    }
    const data = (envelope.data || {}) as Record<string, unknown>;
    return { sn: "", model: String(data.model || "") };
  }
}

/** Check a candidate address without changing the saved one. */
export async function testDeviceAddress(
  ip: string,
  port: number,
): Promise<{ sn: string; model: string }> {
  const base = `http://${ip}:${port}`;
  const post = async (path: string, body: unknown, token?: string): Promise<Envelope> => {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: token } : {}),
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(6_000),
      });
    } catch (err) {
      const timedOut = (err as Error)?.name === "TimeoutError";
      throw new Error(timedOut ? `Device timed out at ${base}` : `Device unreachable at ${base}`);
    }
    try {
      return await parseEnvelope(res);
    } catch {
      throw new Error(`No VF105 API found at ${base}`);
    }
  };

  const publicConfig = await post("/getPublicConfig", {});
  const publicModel = String((publicConfig.data as { model?: unknown } | null)?.model || "");
  if (publicConfig.code !== 200 || !publicModel) {
    throw new Error(`No VF105 API found at ${base}`);
  }
  const auth = await post("/login", { userPassword: config.devicePassword });
  const token = String((auth.data as { accessToken?: string } | null)?.accessToken || "");
  if (auth.code !== 200 || !token) throw new Error(`Device login rejected for ${base}`);
  const cfg = await post("/getConfig", { data: "sys" }, token);
  const data = (cfg.data || {}) as Record<string, unknown>;
  const sys = (data.sys as Record<string, unknown> | undefined) || data;
  return { sn: String(sys.sn || ""), model: String(sys.model || publicModel) };
}

export async function readMqttAddr(): Promise<string> {
  const cfg = await authedPost("/getConfig", "");
  const data = (cfg.data || {}) as Record<string, unknown>;
  const mqtt = (data.mqtt as Record<string, unknown> | undefined) || {};
  return String(mqtt.addr || data["mqtt.addr"] || "");
}

export async function pointDeviceMqtt(mqttUrl: string): Promise<void> {
  await authedPost("/setConfig", { mqtt: { addr: mqttUrl } });
}

export async function getDeviceUser(userId: string): Promise<DeviceUser | null> {
  const envelope = await authedPost("/getUser", { page: 0, size: 10, userId });
  const content = (envelope.data as { content?: Record<string, unknown>[] } | null)?.content;
  const row = Array.isArray(content)
    ? content.find((item) => String(item.userId || "").trim() === userId)
    : null;
  if (!row) return null;
  const nameRaw = row.name != null ? String(row.name).trim() : "";
  return {
    userId,
    name: nameRaw || userId,
    idCard: idCardFromExtra(row.extra),
    face: false,
    passcode: false,
  };
}

/** Granted punches the device still holds because they were never acknowledged. */
export async function pullStoredPunches(): Promise<DevicePunch[]> {
  const punches: DevicePunch[] = [];
  const size = 500;
  for (let page = 0; page < 4; page += 1) {
    const envelope = await authedPost("/getRecord", { page, size });
    const payload = envelope.data as { content?: Record<string, unknown>[]; totalPage?: number } | null;
    const content = Array.isArray(payload?.content) ? payload!.content! : [];
    punches.push(...punchesFromMqtt({ data: content }));
    if (content.length < size || page + 1 >= Number(payload?.totalPage || 0)) break;
  }
  return punches;
}

export function punchesFromMqtt(payload: Record<string, unknown>): DevicePunch[] {
  const batch = Array.isArray(payload.data)
    ? (payload.data as Record<string, unknown>[])
    : payload.data && typeof payload.data === "object"
      ? [payload.data as Record<string, unknown>]
      : Array.isArray(payload.records)
        ? (payload.records as Record<string, unknown>[])
        : [];
  const serialNo = payload.serialNo != null ? String(payload.serialNo) : "";
  return batch
    .map((record, index) => {
      const ts = Number(record.timeStamp ?? record.time);
      const recognizedAt = Number.isFinite(ts)
        ? new Date(String(ts).length > 12 ? ts : ts * 1000).toISOString()
        : new Date().toISOString();
      const type = record.type as string | number | undefined;
      const modality =
        String(type) === "300"
          ? "face"
          : String(type) === "400"
            ? "passcode"
            : String(type || "face");
      const userId = record.userId != null ? String(record.userId) : "";
      return {
        id:
          record.id != null
            ? String(record.id)
            : serialNo
              ? batch.length > 1
                ? `${serialNo}-${index}`
                : serialNo
              : undefined,
        userId,
        name: record.name != null ? String(record.name).trim() : "",
        recognizedAt,
        modality,
        success: record.result == null || Number(record.result) === 0,
      };
    })
    .filter((punch) => punch.success && punch.userId);
}

export type DeviceEnrollment = {
  kind: "card" | "face" | "passcode" | "fingerprint" | "other";
  keyId: string;
  value: string;
};

export type EnrolledDeviceUser = {
  userId: string;
  name: string;
  idCard: string;
  enrollments: DeviceEnrollment[];
};

const KEY_KINDS: Record<string, DeviceEnrollment["kind"]> = {
  "200": "card",
  "201": "card",
  "202": "card",
  "300": "face",
  "400": "passcode",
  "500": "fingerprint",
};

function enrollmentFor(row: Record<string, unknown>): DeviceEnrollment {
  const type = String(row.type ?? "");
  const kind = KEY_KINDS[type] || "other";
  const code = row.code == null ? "" : String(row.code);
  // Face images and passcodes stay on the device; only identifiers are shown.
  const value =
    kind === "face" || kind === "passcode" ? "" : kind === "other" ? `type ${type}: ${code}` : code;
  return { kind, keyId: row.keyId != null ? String(row.keyId) : "", value };
}

async function readAllPages(path: "/getUser" | "/getKey"): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  const size = 100;
  for (let page = 0; page < 200; page += 1) {
    const envelope = await authedPost(path, { page, size });
    const payload = envelope.data as { content?: Record<string, unknown>[]; totalPage?: number } | null;
    const content = Array.isArray(payload?.content) ? payload!.content! : [];
    rows.push(...content);
    if (content.length < size || page + 1 >= Number(payload?.totalPage || 0)) break;
  }
  return rows;
}

/** Read-only list of every user on the device with their enrolled keys. */
export async function listDeviceUsers(): Promise<EnrolledDeviceUser[]> {
  const [persons, keys] = [await readAllPages("/getUser"), await readAllPages("/getKey")];
  const byUser = new Map<string, DeviceEnrollment[]>();
  for (const key of keys) {
    const userId = key.userId != null ? String(key.userId).trim() : "";
    if (!userId) continue;
    byUser.set(userId, [...(byUser.get(userId) || []), enrollmentFor(key)]);
  }
  return persons
    .map((row) => {
      const userId = row.userId != null ? String(row.userId).trim() : "";
      const name = row.name != null ? String(row.name).trim() : "";
      return {
        userId,
        name: name || userId,
        idCard: idCardFromExtra(row.extra),
        enrollments: byUser.get(userId) || [],
      };
    })
    .filter((user) => user.userId)
    .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
}

type PersonRecord = {
  userId: string;
  name: string;
  extra: Record<string, unknown>;
  permissionIds: string[];
};

function extraObject(extra: unknown): Record<string, unknown> {
  if (extra && typeof extra === "object") return { ...(extra as Record<string, unknown>) };
  if (typeof extra === "string" && extra.trim()) {
    try {
      const parsed = JSON.parse(extra) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      // Treat unreadable extra as empty.
    }
  }
  return {};
}

async function readPerson(userId: string): Promise<PersonRecord | null> {
  const envelope = await authedPost("/getUser", { page: 0, size: 10, userId });
  const content = (envelope.data as { content?: Record<string, unknown>[] } | null)?.content;
  const row = Array.isArray(content)
    ? content.find((item) => String(item.userId || "").trim() === userId)
    : null;
  if (!row) return null;
  const permissions = row.permissionIds;
  return {
    userId,
    name: row.name != null ? String(row.name) : "",
    extra: extraObject(row.extra),
    permissionIds: Array.isArray(permissions)
      ? permissions.map(String)
      : String(permissions ?? "").split(",").map((id) => id.trim()).filter(Boolean),
  };
}

function deviceWriteError(path: string, envelope: Envelope): Error {
  const detail = Array.isArray(envelope.data)
    ? envelope.data.map((item: { errmsg?: string }) => item?.errmsg).filter(Boolean).join("; ")
    : "";
  return new Error(detail || envelope.message || `Device ${path} returned code ${envelope.code}`);
}

async function readEnrolledUser(userId: string): Promise<EnrolledDeviceUser | null> {
  const users = await listDeviceUsers();
  return users.find((user) => user.userId === userId) || null;
}

/**
 * Change a user's name and Id number. The device rewrites the whole record, so the
 * current permissions and other extra fields are sent back unchanged. Credentials are untouched.
 */
export async function updateDeviceUser(
  userId: string,
  name: string,
  idCard: string,
): Promise<{ before: EnrolledDeviceUser; after: EnrolledDeviceUser }> {
  const person = await readPerson(userId);
  const before = person ? await readEnrolledUser(userId) : null;
  if (!person || !before) throw new Error(`User ${userId} is not on the device`);
  const extra = { ...person.extra };
  if (idCard) extra.idCard = idCard;
  else delete extra.idCard;
  const envelope = await authedWrite("/modifyUser", [
    { userId, name, extra, permissionIds: person.permissionIds },
  ]);
  if (envelope.code !== 200) throw deviceWriteError("/modifyUser", envelope);
  const after = await readEnrolledUser(userId);
  if (!after) throw new Error(`User ${userId} disappeared after the update`);
  if (after.name !== name || after.idCard !== idCard) {
    throw new Error(`The device did not keep the new name and Id number for ${userId}`);
  }
  const keyIds = (user: EnrolledDeviceUser) => user.enrollments.map((item) => item.keyId).sort().join(",");
  if (keyIds(before) !== keyIds(after)) {
    throw new Error(`Enrolled credentials for ${userId} changed during the update`);
  }
  return { before, after };
}

/** Delete a user and their credentials from the device, then confirm they are gone. */
export async function deleteDeviceUser(userId: string): Promise<EnrolledDeviceUser> {
  const before = await readEnrolledUser(userId);
  if (!before) throw new Error(`User ${userId} is not on the device`);
  const envelope = await authedWrite("/delUser", [userId]);
  if (envelope.code !== 200) throw deviceWriteError("/delUser", envelope);
  if (await readPerson(userId)) throw new Error(`User ${userId} is still on the device after delete`);
  return before;
}
