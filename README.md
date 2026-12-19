# attendance-local

Mac LAN gateway for the VF105. Students and attendance live in Supabase. This service:

1. Talks HTTP to the VF105 on `:8080` (ping, pull users, point MQTT).
2. Runs an MQTT broker and listens for `access_device/v2/event/access`.
3. Pulls the class roster from Supabase (`students`, filtered by `campus_code` + `class`).
4. Matches each student to a device user by `student_code` against the VF105 user id or Id number (`extra.idCard`). Fallback is `students.id`. Display name is never the match key.
5. A campus toggle lists active Supabase campuses and applies GL or BO across Gateway, Classes, and Students. The selection is saved on this Mac.
6. Classes page lists Supabase `class_years` for the selected campus, with a year filter, and assigns the VF105 to one class. Students page shows that campus in one table, with a year filter, then a class dropdown limited to that year, and the device match.
7. Writes each matched punch to Supabase `attendance` for that student and school date.

Repo: https://github.com/dzariq/attendance-local

## Env

Copy `.env.example` to `.env` and fill secrets. Do not commit `.env`.

| Variable | Purpose |
|----------|---------|
| `DEVICE_IP` | VF105 LAN address, e.g. `192.168.0.250` |
| `MQTT_PORT` | Broker port on this Mac (default `1884`) |
| `DEVICE_PORT` | Device HTTP port (default `8080`) |
| `DEVICE_ID` | Local device label (default `dev_vf105_gate`) |
| `DEVICE_PASSWORD` | VF105 web/API password |
| `HTTP_PORT` | Local status page (default `8790`) |
| `CAMPUS_CODE` | Supabase campus filter (`BO` or `GL`) |
| `CLASS` | Supabase class filter, e.g. `GL-Y3C` |
| `SUPABASE_URL` | `https://slrbsuubxsyatwoawoxb.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Preferred key for reading `students` and writing `attendance` |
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

## Test one punch

1. Confirm http://127.0.0.1:8790 shows Supabase reachable, the device reachable, and MQTT on `1884`.
2. Punch on the VF105 for a device user whose `userId` equals a student's `student_code`.
3. The local page lists the Supabase write. The row is in `attendance` for that student and date, status `present` when no row existed or the existing row was `absent`.

## Pull users

From this Mac:

```bash
curl -s -X POST http://127.0.0.1:8790/users/pull \
  -H 'content-type: application/json' \
  -d '{"campus":"GL","class":"GL-Y3C"}'
```

The gateway loads non-archived `students` for that campus and class, reads VF105 `/getUser`, and matches `student_code` to device `userId`. Pass `"syncDevice": true` to create missing device users with `userId = student_code`. Existing VF105 users currently use opaque 10-character ids, so they will show as unmatched until the device user id is the student code.
