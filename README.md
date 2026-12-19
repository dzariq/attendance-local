# attendance-local

Mac LAN gateway for GateMark. Cloud GateMark on Render cannot reach the VF105. This service:

1. Talks HTTP to the VF105 on `:8080` (ping, pull users, point MQTT).
2. Runs an MQTT broker and listens for `access_device/v2/event/access`.
3. Pulls the class roster from Supabase (`students`, filtered by `campus_code` + `class`).
4. Matches each student to a device user by `student_code` (fallback `students.id`). Display name is never the match key.
5. Pushes punches and the matched roster to cloud GateMark over HTTPS.

Repo: https://github.com/dzariq/attendance-local  
Cloud: https://github.com/dzariq/attendance-system · https://attendance-system-36f2.onrender.com

## Env

Copy `.env.example` to `.env` and fill secrets. Do not commit `.env`.

| Variable | Purpose |
|----------|---------|
| `CLOUD_URL` | Cloud GateMark origin, e.g. `https://attendance-system-36f2.onrender.com` |
| `DEVICE_IP` | VF105 LAN address, e.g. `192.168.0.250` |
| `MQTT_PORT` | Broker port on this Mac (default `1883`) |
| `DEVICE_PORT` | Device HTTP port (default `8080`) |
| `DEVICE_ID` | Cloud device id (seeded `dev_vf105_gate`) |
| `DEVICE_PASSWORD` | VF105 web/API password |
| `GATEWAY_SECRET` | Shared with Render `GATEWAY_SECRET` |
| `HTTP_PORT` | Local status page (default `8790`) |
| `CAMPUS_CODE` | Supabase campus filter (`BO` or `GL`) |
| `CLASS` | Supabase class filter, e.g. `GL-Y3C` |
| `SUPABASE_URL` | `https://slrbsuubxsyatwoawoxb.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Preferred key for reading `students` |
| `SUPABASE_ANON_KEY` | Fallback; current RLS returns zero student rows |
| `DATABASE_URL` | Optional direct Postgres fallback |

Render must also have `GATEWAY_SECRET` set to the same value, then redeploy if the process does not reload env.

## Run

```bash
npm install
cp .env.example .env   # then edit
npm start
```

- Local UI: http://127.0.0.1:8790
- Device MQTT URL: `mqtt://<this Mac LAN IP>:1883` (the service points the VF105 at that URL on startup)

If another process already holds `1883`, set `MQTT_PORT` to a free port and restart. The VF105 must use that same port.

## Test one punch

1. Confirm http://127.0.0.1:8790 shows the device reachable and MQTT listening.
2. Punch on the VF105 (face or passcode) for a user that already exists on cloud Students.
3. Open cloud Attendance: https://attendance-system-36f2.onrender.com/attendance

The local page lists the last MQTT events and the cloud ingest result.

## Pull users

Cloud **Pull users** cannot reach the LAN. From this Mac:

```bash
curl -s -X POST http://127.0.0.1:8790/users/pull \
  -H 'content-type: application/json' \
  -d '{"campus":"GL","class":"GL-Y3C"}'
```

The gateway loads non-archived `students` for that campus and class, reads VF105 `/getUser`, and matches `student_code` to device `userId`. Pass `"syncDevice": true` to create missing device users with `userId = student_code`. Existing VF105 users currently use opaque 10-character ids, so they will show as unmatched until the device user id is the student code.
