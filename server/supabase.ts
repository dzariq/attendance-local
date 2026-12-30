import pg from "pg";
import { config } from "./config.js";

export type DeviceSyncStatus = "on_device" | "missing";

export type SchoolStudent = {
  id: string;
  studentCode: string | null;
  name: string;
  campusCode: string | null;
  className: string;
  yearLevel: string;
  archived: boolean;
  deviceSyncStatus: DeviceSyncStatus | null;
};

type StudentRow = {
  id: string;
  student_code: string | null;
  name: string;
  campus_code: string | null;
  class: string;
  year_level: string;
  archived: boolean;
  device_sync_status?: string | null;
};

function restKey(): string {
  return config.supabaseServiceRoleKey || config.supabaseAnonKey;
}

export function supabaseConfigured(): boolean {
  return Boolean(
    (config.supabaseUrl && restKey()) || config.databaseUrl,
  );
}

function mapRow(row: StudentRow): SchoolStudent {
  return {
    id: String(row.id),
    studentCode: row.student_code ? String(row.student_code) : null,
    name: String(row.name),
    campusCode: row.campus_code ? String(row.campus_code) : null,
    className: String(row.class),
    yearLevel: String(row.year_level),
    archived: Boolean(row.archived),
    deviceSyncStatus:
      row.device_sync_status === "on_device" || row.device_sync_status === "missing"
        ? row.device_sync_status
        : null,
  };
}

async function pullViaRest(campus: string): Promise<SchoolStudent[]> {
  const key = restKey();
  if (!config.supabaseUrl || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY or SUPABASE_ANON_KEY are required");
  }
  const students: SchoolStudent[] = [];
  const pageSize = 1000;
  for (let from = 0; from < 20_000; from += pageSize) {
    const params = new URLSearchParams({
      select: "id,student_code,name,campus_code,class,year_level,archived,device_sync_status",
      campus_code: `eq.${campus}`,
      archived: "eq.false",
      order: "student_code.asc.nullslast,name.asc",
    });
    const res = await fetch(`${config.supabaseUrl}/rest/v1/students?${params}`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Range: `${from}-${from + pageSize - 1}`,
      },
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Supabase students query failed (${res.status}): ${text.slice(0, 180)}`)
    }
    const rows = (await res.json()) as StudentRow[];
    students.push(...rows.map(mapRow));
    if (rows.length < pageSize) break;
  }
  return students;
}

async function pullViaDatabase(campus: string): Promise<SchoolStudent[]> {
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  try {
    const result = await client.query<StudentRow>(
      `SELECT id, student_code, name, campus_code, class, year_level, archived, device_sync_status
       FROM public.students
       WHERE campus_code = $1 AND archived = false
       ORDER BY student_code NULLS LAST, name`,
      [campus],
    );
    return result.rows.map(mapRow);
  } finally {
    await client.end();
  }
}

export async function pullCampusStudents(
  campus: string,
): Promise<{ source: "rest" | "database"; students: SchoolStudent[] }> {
  if (!campus) {
    throw new Error("campus is required");
  }
  if (config.supabaseUrl && restKey()) {
    try {
      const students = await pullViaRest(campus);
      // Anon/publishable keys can return 200 with zero rows under RLS.
      if (students.length > 0 || !config.databaseUrl) {
        return { source: "rest", students };
      }
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (config.databaseUrl) {
    return { source: "database", students: await pullViaDatabase(campus) };
  }
  throw new Error(
    "Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY (preferred) or SUPABASE_ANON_KEY",
  );
}

/** Device userId must equal this value. Prefer student_code; fall back to students.id. */
export function deviceUserIdFor(student: SchoolStudent): string | null {
  const code = student.studentCode?.trim() || "";
  if (code) return code;
  const id = student.id.trim();
  return id || null;
}

export type MatchedStudent = SchoolStudent & {
  campusId: string | null;
  classYearId: number | null;
};

type MatchRow = StudentRow & {
  campus_id: string | null;
  class_year_id: number | null;
};

export type PunchWrite = {
  userId: string;
  recognizedAt: string;
  modality: string;
  matchKeys?: string[];
};

export type SchoolClass = {
  id: number;
  className: string;
  campusCode: string;
  yearLevel: string;
  studentCount: number;
};

export type SchoolCampus = {
  campusCode: string;
  name: string;
};

export type PunchResult = {
  userId: string;
  matched: boolean;
  studentCode: string | null;
  date: string;
  action: "inserted" | "updated" | "unchanged" | "unmatched";
  status: string | null;
};

function restHeaders(extra?: Record<string, string>): Record<string, string> {
  const key = restKey();
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    ...extra,
  };
}

function mapMatch(row: MatchRow): MatchedStudent {
  return {
    ...mapRow(row),
    campusId: row.campus_id ? String(row.campus_id) : null,
    classYearId: row.class_year_id == null ? null : Number(row.class_year_id),
  };
}

export function schoolDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kuala_Lumpur",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

export async function supabaseHealth(): Promise<void> {
  if (config.supabaseUrl && restKey()) {
    const res = await fetch(
      `${config.supabaseUrl}/rest/v1/students?select=id&limit=1`,
      { headers: restHeaders() },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Supabase health failed (${res.status}): ${text.slice(0, 180)}`);
    }
    return;
  }
  if (config.databaseUrl) {
    const client = new pg.Client({
      connectionString: config.databaseUrl,
      ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
    });
    await client.connect();
    try {
      await client.query("SELECT 1");
    } finally {
      await client.end();
    }
    return;
  }
  throw new Error("Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY");
}

async function findStudentRest(userId: string, campus: string): Promise<MatchedStudent | null> {
  const select =
    "id,student_code,name,campus_code,campus_id,class,class_year_id,year_level,archived";
  const byCode = new URLSearchParams({
    select,
    student_code: `eq.${userId}`,
    campus_code: `eq.${campus}`,
    archived: "eq.false",
    limit: "1",
  });
  const codeRes = await fetch(`${config.supabaseUrl}/rest/v1/students?${byCode}`, {
    headers: restHeaders(),
  });
  if (!codeRes.ok) {
    throw new Error(`Supabase student lookup failed (${codeRes.status})`);
  }
  const codeRows = (await codeRes.json()) as MatchRow[];
  return codeRows[0] ? mapMatch(codeRows[0]) : null;
}

async function findStudentDb(userId: string, campus: string): Promise<MatchedStudent | null> {
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  try {
    const result = await client.query<MatchRow>(
      `SELECT id, student_code, name, campus_code, campus_id, class, class_year_id, year_level, archived
       FROM public.students
       WHERE archived = false AND campus_code = $2 AND student_code = $1
       LIMIT 1`,
      [userId, campus],
    );
    return result.rows[0] ? mapMatch(result.rows[0]) : null;
  } finally {
    await client.end();
  }
}

async function findStudentForDeviceUser(
  userId: string,
  campus: string,
): Promise<MatchedStudent | null> {
  if (!campus) return null;
  if (config.supabaseUrl && restKey()) {
    try {
      return await findStudentRest(userId, campus);
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (config.databaseUrl) return findStudentDb(userId, campus);
  throw new Error("Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY");
}

function punchRemark(punch: PunchWrite): string {
  return `VF105 ${punch.modality} ${punch.recognizedAt}`;
}

function keepsExistingStatus(status: string): boolean {
  return status === "present" || status === "late" || status === "excused";
}

function attendanceWriteError(action: "insert" | "update", status: number, text: string): Error {
  const detail = text.replace(/\s+/g, " ").slice(0, 280);
  return new Error(`Supabase attendance ${action} failed (${status}): ${detail}`);
}

async function writeAttendanceRest(
  student: MatchedStudent,
  punch: PunchWrite,
  date: string,
): Promise<PunchResult> {
  const existingParams = new URLSearchParams({
    select: "id,status,remarks",
    student_id: `eq.${student.id}`,
    date: `eq.${date}`,
    limit: "1",
  });
  const existingRes = await fetch(
    `${config.supabaseUrl}/rest/v1/attendance?${existingParams}`,
    { headers: restHeaders() },
  );
  if (!existingRes.ok) {
    throw new Error(`Supabase attendance read failed (${existingRes.status})`);
  }
  const existing = (await existingRes.json()) as {
    id: string;
    status: string;
    remarks: string | null;
  }[];
  const remark = punchRemark(punch);
  if (!existing[0]) {
    const insertRes = await fetch(`${config.supabaseUrl}/rest/v1/attendance`, {
      method: "POST",
      headers: restHeaders({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
      body: JSON.stringify({
        student_id: student.id,
        student_name: student.name,
        class: student.className,
        date,
        status: "present",
        remarks: remark,
        campus_code: student.campusCode,
        campus_id: student.campusId,
        class_year_id: student.classYearId,
        academic_year: Number(date.slice(0, 4)),
        marked_by_name: "VF105 gateway",
        marked_at: punch.recognizedAt,
      }),
    });
    if (!insertRes.ok) {
      const text = await insertRes.text();
      throw attendanceWriteError("insert", insertRes.status, text);
    }
    return {
      userId: punch.userId,
      matched: true,
      studentCode: student.studentCode,
      date,
      action: "inserted",
      status: "present",
    };
  }

  const row = existing[0];
  if (keepsExistingStatus(row.status) || row.status !== "absent") {
    return {
      userId: punch.userId,
      matched: true,
      studentCode: student.studentCode,
      date,
      action: "unchanged",
      status: row.status,
    };
  }
  const remarks = row.remarks?.includes(remark)
    ? row.remarks
    : [row.remarks, remark].filter(Boolean).join(" · ");
  const nextStatus = "present";
  const patchRes = await fetch(
    `${config.supabaseUrl}/rest/v1/attendance?id=eq.${row.id}`,
    {
      method: "PATCH",
      headers: restHeaders({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
      body: JSON.stringify({
        status: nextStatus,
        remarks,
        marked_by_name: "VF105 gateway",
        marked_at: punch.recognizedAt,
        updated_at: new Date().toISOString(),
      }),
    },
  );
  if (!patchRes.ok) {
    const text = await patchRes.text();
    throw attendanceWriteError("update", patchRes.status, text);
  }
  return {
    userId: punch.userId,
    matched: true,
    studentCode: student.studentCode,
    date,
    action: "updated",
    status: nextStatus,
  };
}

async function writeAttendanceDb(
  student: MatchedStudent,
  punch: PunchWrite,
  date: string,
): Promise<PunchResult> {
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  try {
    const existing = await client.query<{ id: string; status: string; remarks: string | null }>(
      `SELECT id, status, remarks FROM public.attendance
       WHERE student_id = $1 AND date = $2
       LIMIT 1`,
      [student.id, date],
    );
    const remark = punchRemark(punch);
    if (!existing.rows[0]) {
      await client.query(
        `INSERT INTO public.attendance
          (student_id, student_name, class, date, status, remarks, campus_code, campus_id, class_year_id, academic_year, marked_by_name, marked_at)
         VALUES ($1,$2,$3,$4,'present',$5,$6,$7,$8,$9,'VF105 gateway',$10)`,
        [
          student.id,
          student.name,
          student.className,
          date,
          remark,
          student.campusCode,
          student.campusId,
          student.classYearId,
          Number(date.slice(0, 4)),
          punch.recognizedAt,
        ],
      );
      return {
        userId: punch.userId,
        matched: true,
        studentCode: student.studentCode,
        date,
        action: "inserted",
        status: "present",
      };
    }
    const row = existing.rows[0];
    if (keepsExistingStatus(row.status) || row.status !== "absent") {
      return {
        userId: punch.userId,
        matched: true,
        studentCode: student.studentCode,
        date,
        action: "unchanged",
        status: row.status,
      };
    }
    const remarks = row.remarks?.includes(remark)
      ? row.remarks
      : [row.remarks, remark].filter(Boolean).join(" · ");
    await client.query(
      `UPDATE public.attendance
       SET status = 'present', remarks = $2, marked_by_name = 'VF105 gateway', marked_at = $3, updated_at = now()
       WHERE id = $1 AND status = 'absent'`,
      [row.id, remarks, punch.recognizedAt],
    );
    return {
      userId: punch.userId,
      matched: true,
      studentCode: student.studentCode,
      date,
      action: "updated",
      status: "present",
    };
  } finally {
    await client.end();
  }
}

async function restPages<T>(path: string, params: URLSearchParams): Promise<T[]> {
  const rows: T[] = [];
  const pageSize = 1000;
  for (let from = 0; from < 20_000; from += pageSize) {
    const res = await fetch(`${config.supabaseUrl}/rest/v1/${path}?${params}`, {
      headers: restHeaders({ Range: `${from}-${from + pageSize - 1}` }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Supabase ${path} query failed (${res.status}): ${text.slice(0, 180)}`);
    }
    const page = (await res.json()) as T[];
    rows.push(...page);
    if (page.length < pageSize) break;
  }
  return rows;
}

export async function updateDeviceSyncStatuses(
  campus: string,
  rows: Array<{ id: string; status: DeviceSyncStatus }>,
): Promise<number> {
  if (!campus || rows.length === 0) return 0;
  const ids = rows.map((row) => row.id);
  const statuses = rows.map((row) => row.status);
  if (config.databaseUrl) {
    const client = new pg.Client({
      connectionString: config.databaseUrl,
      ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
    });
    await client.connect();
    try {
      const result = await client.query(
        `UPDATE public.students AS s
         SET device_sync_status = v.status
         FROM (
           SELECT UNNEST($1::uuid[]) AS id, UNNEST($2::text[]) AS status
         ) AS v
         WHERE s.id = v.id
           AND s.campus_code = $3
           AND s.archived = false
           AND s.device_sync_status IS DISTINCT FROM v.status`,
        [ids, statuses, campus],
      );
      return result.rowCount ?? 0;
    } finally {
      await client.end();
    }
  }
  if (!config.supabaseUrl || !restKey()) {
    throw new Error("Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY");
  }
  let updated = 0;
  for (const status of ["on_device", "missing"] as const) {
    const group = rows.filter((row) => row.status === status).map((row) => row.id);
    for (let i = 0; i < group.length; i += 100) {
      const chunk = group.slice(i, i + 100);
      const params = new URLSearchParams({
        id: `in.(${chunk.join(",")})`,
        campus_code: `eq.${campus}`,
        archived: "eq.false",
      });
      const res = await fetch(`${config.supabaseUrl}/rest/v1/students?${params}`, {
        method: "PATCH",
        headers: restHeaders({
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        }),
        body: JSON.stringify({ device_sync_status: status }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Supabase device sync status update failed (${res.status}): ${text.slice(0, 180)}`);
      }
      updated += chunk.length;
    }
  }
  return updated;
}

export async function listActiveStudents(): Promise<SchoolStudent[]> {
  if (config.supabaseUrl && restKey()) {
    try {
      const params = new URLSearchParams({
        select: "id,student_code,name,campus_code,class,year_level,archived,device_sync_status",
        archived: "eq.false",
        order: "campus_code.asc,class.asc,student_code.asc.nullslast,name.asc",
      });
      const rows = await restPages<StudentRow>("students", params);
      if (rows.length > 0 || !config.databaseUrl) return rows.map(mapRow);
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (!config.databaseUrl) {
    throw new Error("Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY");
  }
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  try {
    const result = await client.query<StudentRow>(
      `SELECT id, student_code, name, campus_code, class, year_level, archived, device_sync_status
       FROM public.students
       WHERE archived = false
       ORDER BY campus_code, class, student_code NULLS LAST, name`,
    );
    return result.rows.map(mapRow);
  } finally {
    await client.end();
  }
}

export async function listCampuses(): Promise<SchoolCampus[]> {
  type CampusRow = {
    campus_code: string | null;
    name: string | null;
    is_active: boolean | null;
    sort_order: number | null;
  };
  let rows: CampusRow[] = [];
  if (config.supabaseUrl && restKey()) {
    try {
      const params = new URLSearchParams({
        select: "campus_code,name,is_active,sort_order",
        is_active: "eq.true",
        order: "sort_order.asc,campus_code.asc",
      });
      rows = await restPages<CampusRow>("campuses", params);
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (rows.length === 0 && config.databaseUrl) {
    const client = new pg.Client({
      connectionString: config.databaseUrl,
      ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
    });
    await client.connect();
    try {
      const result = await client.query<CampusRow>(
        `SELECT campus_code, name, is_active, sort_order
         FROM public.campuses
         WHERE is_active = true
         ORDER BY sort_order, campus_code`,
      );
      rows = result.rows;
    } finally {
      await client.end();
    }
  }
  return rows
    .map((row) => ({
      campusCode: row.campus_code ? String(row.campus_code) : "",
      name: row.name ? String(row.name) : String(row.campus_code || ""),
    }))
    .filter((row) => row.campusCode);
}

export async function listClasses(): Promise<SchoolClass[]> {
  const students = await listActiveStudents();
  const counts = new Map<string, number>();
  for (const student of students) {
    const key = `${student.campusCode || ""}/${student.className}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  type ClassRow = {
    id: number;
    class_name: string;
    campus_code: string | null;
    year_level: string | null;
    active: boolean;
  };

  let rows: ClassRow[] = [];
  if (config.supabaseUrl && restKey()) {
    try {
      const params = new URLSearchParams({
        select: "id,class_name,campus_code,year_level,active",
        active: "eq.true",
        order: "campus_code.asc,class_name.asc",
      });
      rows = await restPages<ClassRow>("class_years", params);
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (rows.length === 0 && config.databaseUrl) {
    const client = new pg.Client({
      connectionString: config.databaseUrl,
      ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
    });
    await client.connect();
    try {
      const result = await client.query<ClassRow>(
        `SELECT id, class_name, campus_code, year_level, active
         FROM public.class_years
         WHERE active = true
         ORDER BY campus_code, class_name`,
      );
      rows = result.rows;
    } finally {
      await client.end();
    }
  }

  return rows.map((row) => {
    const campusCode = row.campus_code ? String(row.campus_code) : "";
    const className = String(row.class_name);
    return {
      id: Number(row.id),
      className,
      campusCode,
      yearLevel: row.year_level ? String(row.year_level) : "",
      studentCount: counts.get(`${campusCode}/${className}`) || 0,
    };
  });
}

export async function recordAttendancePunch(
  punch: PunchWrite,
  campus: string,
): Promise<PunchResult> {
  const date = schoolDate(punch.recognizedAt);
  const keys = [...new Set([punch.userId, ...(punch.matchKeys || [])].map((key) => key.trim()).filter(Boolean))];
  let student: MatchedStudent | null = null;
  for (const key of keys) {
    student = await findStudentForDeviceUser(key, campus);
    if (student) break;
  }
  if (!student) {
    return {
      userId: punch.userId,
      matched: false,
      studentCode: null,
      date,
      action: "unmatched",
      status: null,
    };
  }
  if (config.supabaseUrl && restKey()) {
    try {
      return await writeAttendanceRest(student, punch, date);
    } catch (err) {
      const message = (err as Error).message;
      if (/WEEKEND_BLOCKED|HOLIDAY_BLOCKED|FUTURE_DATE_BLOCKED/.test(message) || !config.databaseUrl) {
        throw err;
      }
    }
  }
  if (config.databaseUrl) return writeAttendanceDb(student, punch, date);
  throw new Error("Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY");
}

export type AttendanceEntry = {
  id: string;
  studentCode: string | null;
  name: string;
  className: string;
  yearLevel: string;
  date: string;
  status: string;
  punchAt: string | null;
};

type AttendanceRow = {
  id: string;
  student_name: string | null;
  class: string | null;
  date: string;
  status: string;
  remarks: string | null;
  marked_by_name: string | null;
  marked_at: string | Date | null;
  student_code: string | null;
  student_name_current: string | null;
  year_level: string | null;
};

function punchTime(row: AttendanceRow): string | null {
  const fromRemark = row.remarks?.match(
    /VF105 .*?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/,
  )?.[1];
  const value = fromRemark || (row.marked_by_name === "VF105 gateway" ? row.marked_at : null);
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function mapAttendance(row: AttendanceRow): AttendanceEntry {
  return {
    id: String(row.id),
    studentCode: row.student_code ? String(row.student_code) : null,
    name: String(row.student_name || row.student_name_current || ""),
    className: String(row.class || ""),
    yearLevel: String(row.year_level || ""),
    date: String(row.date),
    status: String(row.status),
    punchAt: punchTime(row),
  };
}

async function attendanceViaRest(campus: string, date: string): Promise<AttendanceRow[]> {
  type RestRow = Omit<AttendanceRow, "student_code" | "student_name_current" | "year_level"> & {
    students: { student_code: string | null; name: string | null; year_level: string | null } | null;
    class_years: { year_level: string | null } | null;
  };
  const params = new URLSearchParams({
    select:
      "id,student_name,class,date,status,remarks,marked_by_name,marked_at,students(student_code,name,year_level),class_years(year_level)",
    campus_code: `eq.${campus}`,
    date: `eq.${date}`,
    order: "class.asc,student_name.asc,id.asc",
  });
  const rows = await restPages<RestRow>("attendance", params);
  return rows.map(({ students, class_years, ...row }) => ({
    ...row,
    student_code: students?.student_code ?? null,
    student_name_current: students?.name ?? null,
    year_level: class_years?.year_level || students?.year_level || null,
  }));
}

async function attendanceViaDatabase(campus: string, date: string): Promise<AttendanceRow[]> {
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  try {
    const result = await client.query<AttendanceRow>(
      `SELECT a.id, a.student_name, a.class, a.date::text AS date, a.status, a.remarks,
              a.marked_by_name, a.marked_at, s.student_code, s.name AS student_name_current,
              COALESCE(NULLIF(cy.year_level, ''), s.year_level) AS year_level
       FROM public.attendance a
       LEFT JOIN public.students s ON s.id = a.student_id
       LEFT JOIN public.class_years cy ON cy.id = a.class_year_id
       WHERE a.campus_code = $1 AND a.date = $2
       ORDER BY a.class, a.student_name, a.id`,
      [campus, date],
    );
    return result.rows;
  } finally {
    await client.end();
  }
}

/** Read one campus's attendance for a single school date. */
export async function listAttendance(campus: string, date: string): Promise<AttendanceEntry[]> {
  if (!campus || !date) throw new Error("campus and date are required");
  if (config.supabaseUrl && restKey()) {
    try {
      const rows = await attendanceViaRest(campus, date);
      if (rows.length > 0 || config.supabaseServiceRoleKey || !config.databaseUrl) {
        return rows.map(mapAttendance);
      }
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (config.databaseUrl) return (await attendanceViaDatabase(campus, date)).map(mapAttendance);
  throw new Error("Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY");
}
