import { config } from "./config.js";
import type { DevicePunch, DeviceUser } from "./device.js";

async function cloudFetch(path: string, body?: unknown) {
  const res = await fetch(`${config.cloudUrl}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.gatewaySecret}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    const message =
      json && typeof json === "object" && "message" in json
        ? String((json as { message: unknown }).message)
        : json && typeof json === "object" && "error" in json
          ? String((json as { error: unknown }).error)
          : `Cloud ${path} failed (${res.status})`;
    throw new Error(message);
  }
  return json;
}

export async function cloudHealth() {
  return cloudFetch("/api/v1/gateway/health");
}

export async function pushPunches(records: DevicePunch[]) {
  return cloudFetch("/api/v1/gateway/punches", {
    deviceId: config.deviceId,
    records,
  });
}

export async function pushUsers(users: DeviceUser[]) {
  return cloudFetch("/api/v1/gateway/users", {
    deviceId: config.deviceId,
    users,
  });
}
