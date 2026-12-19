import { deviceUserIdFor, pullClassStudents } from "../server/supabase.js";

const campus = process.argv[2] || "GL";
const className = process.argv[3] || "GL-Y3C";
const roster = await pullClassStudents(campus, className);
const withCode = roster.students.filter((student) => deviceUserIdFor(student)).length;
console.log(
  JSON.stringify({
    source: roster.source,
    campus,
    class: className,
    count: roster.students.length,
    withMatchKey: withCode,
    sampleKeyLen: roster.students[0]
      ? (deviceUserIdFor(roster.students[0]) || "").length
      : 0,
  }),
);
