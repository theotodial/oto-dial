import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/routes/admin/adminUsersUpdate.js"), "utf8");
test("admin set-password route stores a bcrypt hash, never plaintext", () => {
  assert.match(src, /user\.password\s*=\s*await bcrypt\.hash\(password,\s*10\)/);
  assert.doesNotMatch(src, /user\.password\s*=\s*password\s*;/);
});
