# attendance-local

Mac LAN gateway for the VF105. Students and attendance live in Supabase. This service:

1. Talks HTTP to the VF105 on `:8080` (ping, pull users, point MQTT).
2. Runs an MQTT broker and listens for `access_device/v2/event/access`. After a punch is settled and stored in the local punch log, it replies on `access_device/v2/event/<device serial>/access_reply` so the device deletes that record. Temporary failures are not acknowledged, so the device resends them.
3. Pulls the campus roster from Supabase (`students`, filtered by `campus_code`).
4. Matches each student to a device user on the selected campus by `student_code` against the VF105 user id or Id number (`extra.idCard`). Display name is never the match key. `student_code` is unique per campus, so the VF105 is not assigned to a class.
5. A campus toggle lists active Supabase campuses and applies GL or BO across every page. The selection is saved on this Mac.
6. Classes page lists Supabase `class_years` for the selected campus, with a year filter. Students page shows that campus in one table, with a year filter, then a class dropdown limited to that year, and the device match. Those filters are for viewing only.
7. When the gateway rematches the selected campus, it writes `students.device_sync_status` as `on_device` or `missing`.
8. Writes each matched punch to Supabase `attendance` for that student and school date.
9. Device page sets and tests the VF105 IP and port. The saved address is used immediately and stored in `data/device-address.json`.
10. Attendance page shows a read-only, auto-refreshing view of Supabase `attendance` for the selected campus and one date, with year and class filters. Punch times are shown in Malaysia time. Above that table, a live device punch log lists every granted VF105 punch and whether it was saved to Supabase. The log is stored in `data/punch-log.json`, with one entry per device event.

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
| `CAMPUS_CODE` | Default campus (`BO` or `GL`) until the campus toggle is used |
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
2. Punch on the VF105 for a device user whose `userId` or Id number equals a student's `student_code` on the selected campus.
3. The local page lists the Supabase write. The row is in `attendance` for that student and date, status `present` when no row existed or the existing row was `absent`. An existing `present`, `late`, or `excused` row is left unchanged. Weekend and holiday inserts are refused by the Supabase calendar trigger.

## Pull users

From this Mac:

```bash
curl -s -X POST http://127.0.0.1:8790/users/pull \
  -H 'content-type: application/json' \
  -d '{"campus":"GL"}'
```

The gateway loads non-archived `students` for that campus, reads VF105 `/getUser`, and matches `student_code` to device `userId` or Id number. Pass `"syncDevice": true` to create missing device users with `userId = student_code`. Existing VF105 users currently use opaque 10-character ids, so they match when the Id number is the student code.
