import assert from "node:assert/strict";
import test from "node:test";
import { checkCommitSubject } from "./commit-msg.mjs";

test("T2 negative-control: commit subjects must follow Conventional Commits", () => {
  for (const good of [
    "fix(tray): keep popover above full-screen apps",
    "feat!: drop v3 config import",
    "build(deps,ci): pin toolchains",
    "chore(release): v7.0.0",
    "Merge pull request #4 from owner/branch",
    "fixup! fix(ui): spacing",
  ]) {
    assert.equal(checkCommitSubject(good), null, good);
  }
  for (const bad of [
    "update stuff",
    "Fix: capitalised type",
    "fix(ui)+docs: two types",
    "feat(UI): upper-case scope",
    "fix:missing space",
    `fix: ${"x".repeat(100)}`,
  ]) {
    assert.ok(checkCommitSubject(bad), bad);
  }
});
