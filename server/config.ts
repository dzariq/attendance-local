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
  cloudUrl: required("CLOUD_URL").replace(/\/$/, ""),
  gatewaySecret: required("GATEWAY_SECRET"),
  deviceIp: required("DEVICE_IP"),
  devicePort: Number(process.env.DEVICE_PORT) || 8080,
  deviceId: process.env.DEVICE_ID?.trim() || "dev_vf105_gate",
  devicePassword: process.env.DEVICE_PASSWORD?.trim() || "",
  mqttPort: Number(process.env.MQTT_PORT) || 1883,
  httpPort: Number(process.env.HTTP_PORT) || 8790,
  campusCode: process.env.CAMPUS_CODE?.trim() || "",
  className: process.env.CLASS?.trim() || "",
  supabaseUrl: (process.env.SUPABASE_URL?.trim() || "").replace(/\/$/, ""),
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "",
  supabaseAnonKey:
    process.env.SUPABASE_ANON_KEY?.trim() ||
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim() ||
    "",
  databaseUrl: process.env.DATABASE_URL?.trim() || "",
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
