import { deviceUserIdFor, pullCampusStudents } from "../server/supabase.js";

const campus = process.argv[2] || "GL";
const roster = await pullCampusStudents(campus);
const withCode = roster.students.filter((student) => deviceUserIdFor(student)).length;
console.log(
  JSON.stringify({
    source: roster.source,
    campus,
    count: roster.students.length,
    withMatchKey: withCode,
    sampleKeyLen: roster.students[0]
      ? (deviceUserIdFor(roster.students[0]) || "").length
      : 0,
  }),
);
