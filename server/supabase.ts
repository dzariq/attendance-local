import pg from "pg";
import { config } from "./config.js";

export type SchoolStudent = {
  id: string;
  studentCode: string | null;
  name: string;
  campusCode: string | null;
  className: string;
  yearLevel: string;
  archived: boolean;
};

type StudentRow = {
  id: string;
  student_code: string | null;
  name: string;
  campus_code: string | null;
  class: string;
  year_level: string;
  archived: boolean;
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
  };
}

async function pullViaRest(campus: string, className: string): Promise<SchoolStudent[]> {
  const key = restKey();
  if (!config.supabaseUrl || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY or SUPABASE_ANON_KEY are required");
  }
  const students: SchoolStudent[] = [];
  const pageSize = 1000;
  for (let from = 0; from < 20_000; from += pageSize) {
    const params = new URLSearchParams({
      select: "id,student_code,name,campus_code,class,year_level,archived",
      campus_code: `eq.${campus}`,
      class: `eq.${className}`,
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

async function pullViaDatabase(campus: string, className: string): Promise<SchoolStudent[]> {
  const client = new pg.Client({
    connectionString: config.databaseUrl,
    ssl: config.databaseUrl.includes("supabase") ? { rejectUnauthorized: false } : undefined,
  });
  await client.connect();
  try {
    const result = await client.query<StudentRow>(
      `SELECT id, student_code, name, campus_code, class, year_level, archived
       FROM public.students
       WHERE campus_code = $1 AND class = $2 AND archived = false
       ORDER BY student_code NULLS LAST, name`,
      [campus, className],
    );
    return result.rows.map(mapRow);
  } finally {
    await client.end();
  }
}

export async function pullClassStudents(
  campus: string,
  className: string,
): Promise<{ source: "rest" | "database"; students: SchoolStudent[] }> {
  if (!campus || !className) {
    throw new Error("campus and class are required");
  }
  if (config.supabaseUrl && restKey()) {
    try {
      const students = await pullViaRest(campus, className);
      // Anon/publishable keys can return 200 with zero rows under RLS.
      if (students.length > 0 || !config.databaseUrl) {
        return { source: "rest", students };
      }
    } catch (err) {
      if (!config.databaseUrl) throw err;
    }
  }
  if (config.databaseUrl) {
    return { source: "database", students: await pullViaDatabase(campus, className) };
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
