import { createServer, type Server } from "node:net";
import { Aedes } from "aedes";
import { config } from "./config.js";

export type MqttHandler = (topic: string, payload: Buffer) => void;

let server: Server | null = null;
let activeBroker: Aedes | null = null;

export function publishMqtt(topic: string, payload: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!activeBroker) {
      reject(new Error("MQTT broker is not running"));
      return;
    }
    activeBroker.publish(
      {
        cmd: "publish",
        topic,
        payload: Buffer.from(JSON.stringify(payload)),
        qos: 1,
        retain: false,
        dup: false,
      },
      (err) => (err ? reject(err) : resolve()),
    );
  });
}

export async function startMqttBroker(onPublish: MqttHandler): Promise<void> {
  if (server) return;
  const broker = await Aedes.createBroker();
  activeBroker = broker;
  broker.on("publish", (packet, client) => {
    if (!client) return;
    const topic = packet.topic || "";
    const payload = Buffer.isBuffer(packet.payload)
      ? packet.payload
      : Buffer.from(String(packet.payload ?? ""));
    onPublish(topic, payload);
  });
  broker.on("client", (client) => {
    console.log(`[mqtt] client connected ${client.id}`);
  });
  server = createServer(broker.handle);
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(config.mqttPort, "0.0.0.0", () => {
      server!.off("error", reject);
      resolve();
    });
  });
  console.log(`[mqtt] broker listening on 0.0.0.0:${config.mqttPort}`);
}
