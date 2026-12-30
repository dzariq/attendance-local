import fs from "node:fs";
import { isIPv4 } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";

export type DeviceAddress = {
  ip: string;
  port: number;
};

const filePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  "device-address.json",
);

export function parseDeviceAddress(input: { ip?: unknown; port?: unknown }): DeviceAddress {
  const ip = String(input.ip ?? "").trim();
  if (!isIPv4(ip)) throw new Error("Enter a valid IPv4 address, for example 192.168.0.135");
  const port = Number(String(input.port ?? "").trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Enter a port between 1 and 65535");
  }
  return { ip, port };
}

function apply(address: DeviceAddress) {
  config.deviceIp = address.ip;
  config.devicePort = address.port;
}

export function loadDeviceAddress(): DeviceAddress {
  try {
    apply(parseDeviceAddress(JSON.parse(fs.readFileSync(filePath, "utf8"))));
  } catch {
    // Keep the env default until an address is saved in the UI.
  }
  return getDeviceAddress();
}

export function getDeviceAddress(): DeviceAddress {
  return { ip: config.deviceIp, port: config.devicePort };
}

export function saveDeviceAddress(address: DeviceAddress): DeviceAddress {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(address, null, 2)}\n`);
  apply(address);
  return getDeviceAddress();
}
