// A test reporter for `npm run selftest`: one JSON line per finished test, with its file, name, result, time,
// the reason a skip gives and the message a failure gives. Read by scripts/selftest.ts; not for people.
const text = (e) => {
  if (!e) return undefined;
  const inner = e.cause ?? e;
  const message = inner?.message ?? String(inner);
  return String(message).slice(0, 4000);
};

export default async function* selftestReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const d = event.data;
    if (d.details?.type === "suite") continue;
    const failed = event.type === "test:fail";
    const result = failed ? "failed" : d.skip !== undefined && d.skip !== false ? "skipped" : d.todo !== undefined && d.todo !== false ? "todo" : "passed";
    yield JSON.stringify({
      selftest: 1,
      file: d.file,
      name: d.name,
      nesting: d.nesting,
      result,
      ms: Math.round(d.details?.duration_ms ?? 0),
      ...(typeof d.skip === "string" ? { reason: d.skip } : {}),
      ...(failed ? { error: text(d.details?.error) } : {}),
    }) + "\n";
  }
}
