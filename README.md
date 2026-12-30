# attendance-local

Mac LAN gateway for the VF105. This service:

1. Talks HTTP to the VF105 on `:8080` (ping, read users, point MQTT).
2. Runs an MQTT broker and listens for `access_device/v2/event/access`. After a punch is stored in the local punch log, it replies on `access_device/v2/event/<device serial>/access_reply` so the device deletes that record. If the log cannot be written or the device user cannot be read, the event is not acknowledged and the device resends it.
3. Attendance page shows a live device punch log of every granted VF105 punch, stored in `data/punch-log.json` with one entry per device event. Punches are not written to Supabase. Below the log is a read-only view of Supabase student `attendance` for one date.
4. Classes and Students pages are read-only views of Supabase `class_years` and `students` across all campuses.
5. Device page sets and tests the VF105 IP and port. The saved address is used immediately and stored in `data/device-address.json`.

Repo: https://github.com/dzariq/attendance-local

## Env

Copy `.env.example` to `.env` and fill secrets. Do not commit `.env`.

| Variable | Purpose |
|----------|---------|
| `DEVICE_IP` | Default VF105 LAN address until one is saved on the Device page |
| `MQTT_PORT` | Broker port on this Mac (default `1884`) |
| `DEVICE_PORT` | Default device HTTP port (default `8080`) until one is saved on the Device page |
| `DEVICE_ID` | Local device label (default `dev_vf105_gate`) |
| `DEVICE_PASSWORD` | VF105 web/API password |
| `HTTP_PORT` | Local status page (default `8790`) |
| `SUPABASE_URL` | `https://slrbsuubxsyatwoawoxb.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Preferred key for reading Supabase |
| `SUPABASE_ANON_KEY` | Fallback; current RLS returns zero student rows |
| `DATABASE_URL` | Optional direct Postgres fallback |

## Run

```bash
npm install
cp .env.example .env   # then edit
npm start
```

- Local UI: http://127.0.0.1:8790
- Device MQTT URL: `mqtt://<this Mac LAN IP>:1884` (the service points the VF105 at that URL on startup)
