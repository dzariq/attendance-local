import { networkInterfaces } from "node:os";
import dotenv from "dotenv";

dotenv.config();

function required(name: string): string {
  const value = process.env[name]?.trim() ?? "";
  if (!value) {
    throw new Error(`Missing env ${name}. Copy .env.example to .env and fill it.`);
  }
  return value;
}

export const config = {
  deviceIp: required("DEVICE_IP"),
  devicePort: Number(process.env.DEVICE_PORT) || 8080,
  deviceId: process.env.DEVICE_ID?.trim() || "dev_vf105_gate",
  devicePassword: process.env.DEVICE_PASSWORD?.trim() || "",
  mqttPort: Number(process.env.MQTT_PORT) || 1884,
  httpPort: Number(process.env.HTTP_PORT) || 8790,
};

export function detectLanIp(): string {
  const nets = networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const entry of entries || []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (entry.address.startsWith("192.168.") || entry.address.startsWith("10.")) {
        return entry.address;
      }
    }
  }
  return "127.0.0.1";
}

export function deviceMqttUrl(): string {
  return `mqtt://${detectLanIp()}:${config.mqttPort}`;
}
