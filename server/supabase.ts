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

/** Device userId must equal this value. Prefer student_code; fall back to students.id. */
export function deviceUserIdFor(student: SchoolStudent): string | null {
  const code = student.studentCode?.trim() || "";
  if (code) return code;
  const id = student.id.trim();
  return id || null;
}

export type SchoolClass = {
  id: number;
  className: string;
  campusCode: string;
  yearLevel: string;
  studentCount: number;
};

function restHeaders(extra?: Record<string, string>): Record<string, string> {
  const key = restKey();
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    ...extra,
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

async function attendanceViaRest(date: string): Promise<AttendanceRow[]> {
  type RestRow = Omit<AttendanceRow, "student_code" | "student_name_current" | "year_level"> & {
    students: { student_code: string | null; name: string | null; year_level: string | null } | null;
    class_years: { year_level: string | null } | null;
  };
  const params = new URLSearchParams({
    select:
      "id,student_name,class,date,status,remarks,marked_by_name,marked_at,students(student_code,name,year_level),class_years(year_level)",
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

async function attendanceViaDatabase(date: string): Promise<AttendanceRow[]> {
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
       WHERE a.date = $1
       ORDER BY a.class, a.student_name, a.id`,
      [date],
    );
    return result.rows;
  } finally {
    await client.end();
  }
}

/** Read student attendance for a single school date. */
export async function listAttendance(date: string): Promise<AttendanceEntry[]> {
  if (!date) throw new Error("date is required");
  if (config.supabaseUrl && restKey()) {
    try {
      const rows = await attendanceViaRest(date);
      if (rows.length > 0 || config.supabaseServiceRoleKey || !config.databaseUrl) {
        return rows.map(mapAttendance);
      }
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (config.databaseUrl) return (await attendanceViaDatabase(date)).map(mapAttendance);
  throw new Error("Set SUPABASE_URL plus SUPABASE_SERVICE_ROLE_KEY");
}
