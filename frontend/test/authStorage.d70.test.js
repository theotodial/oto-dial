/**
 * D70 — Client auth storage clear helpers.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALL_AUTH_STORAGE_KEYS,
  ADMIN_TOKEN_KEY,
  AFFILIATE_TOKEN_KEY,
  USER_TOKEN_KEY,
  clearAllClientAuthStorage,
} from "../src/utils/authStorage.js";

test("D70: ALL_AUTH_STORAGE_KEYS covers user/admin/affiliate", () => {
  assert.ok(ALL_AUTH_STORAGE_KEYS.includes(USER_TOKEN_KEY));
  assert.ok(ALL_AUTH_STORAGE_KEYS.includes(ADMIN_TOKEN_KEY));
  assert.ok(ALL_AUTH_STORAGE_KEYS.includes(AFFILIATE_TOKEN_KEY));
});

test("D70: clearAllClientAuthStorage removes known keys when localStorage present", () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  store.set(USER_TOKEN_KEY, "u");
  store.set(ADMIN_TOKEN_KEY, "a");
  store.set(AFFILIATE_TOKEN_KEY, "f");
  store.set("unrelated", "keep");
  clearAllClientAuthStorage();
  assert.equal(store.has(USER_TOKEN_KEY), false);
  assert.equal(store.has(ADMIN_TOKEN_KEY), false);
  assert.equal(store.has(AFFILIATE_TOKEN_KEY), false);
  assert.equal(store.get("unrelated"), "keep");
});
