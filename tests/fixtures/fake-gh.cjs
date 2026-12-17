"use strict";
// Stands in for the GitHub CLI in tests. It answers `issue list` and `pr list` from the
// fake-gh.json in its working directory (the connected project) and notes every call in the file
// named by FAKE_GH_LOG.
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) {
  fs.appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify({ args, cwd: process.cwd(), prompts: process.env.GH_PROMPT_DISABLED ?? null })}\n`);
}

const file = path.join(process.cwd(), "fake-gh.json");
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
const kind = args[0] === "issue" ? "issues" : "prs";
// `fail` is what gh prints when it gives up: one text for every command, or one per list.
const failure = typeof state.fail === "string" ? state.fail : state.fail?.[kind];
if (failure) {
  process.stderr.write(`${failure}\n`);
  process.exit(1);
}
process.stdout.write(typeof state.raw === "string" ? state.raw : JSON.stringify(state[kind] ?? []));
