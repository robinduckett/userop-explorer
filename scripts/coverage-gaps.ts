// Dev helper: print uncovered statements/branches from the merged istanbul JSON.
export {};
const data: any = await Bun.file("coverage/coverage-final.json").json();
for (const [file, cov] of Object.entries<any>(data)) {
  const short = file.replace(/\\/g, "/").split("/userop-explorer/")[1];
  const stmts: string[] = [];
  for (const [id, count] of Object.entries<any>(cov.s)) {
    if (count === 0) {
      const loc = cov.statementMap[id];
      stmts.push(`${loc.start.line}`);
    }
  }
  const branches: string[] = [];
  for (const [id, counts] of Object.entries<any>(cov.b)) {
    (counts as number[]).forEach((count, i) => {
      if (count === 0) {
        const loc = cov.branchMap[id];
        branches.push(`${loc.loc.start.line}[${i}:${loc.type}]`);
      }
    });
  }
  if (stmts.length || branches.length) {
    console.log(`${short}\n  stmts: ${[...new Set(stmts)].join(",")}\n  branches: ${branches.join(" ")}`);
  }
}
