import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { worktreeInUse } from "../src/worktree.ts";

const path = "C:\\Users\\a\\DotWorktrees\\proje\\giris-1";

test("yalnızca silinen kart kullanıyorsa worktree boştadır", () => {
  assert.equal(worktreeInUse([{ id: "a", cwd: path }], "a", path), false);
});

test("kopyalanan kart ve alt klasördeki kart worktree'yi kullanıyor sayılır", () => {
  assert.equal(worktreeInUse([{ id: "b", cwd: path }], "a", path), true);
  assert.equal(
    worktreeInUse([{ id: "b", cwd: "c:/users/a/DotWorktrees/proje/giris-1/web/" }], "a", path),
    true,
  );
});

test("benzer adlı komşu klasör ve boş klasör eşleşmez", () => {
  const others = [
    { id: "b", cwd: `${path}0` },
    { id: "c", cwd: "" },
  ];
  assert.equal(worktreeInUse(others, "a", path), false);
});

test("worktree pencerelerinin metinleri tüm dillerde çevrili", () => {
  const keys = new Set<string>();
  for (const file of ["WorktreePromptDialog", "WorktreeRemoveDialog", "ChangedFiles"]) {
    const source = readFileSync(new URL(`../src/components/${file}.tsx`, import.meta.url), "utf8");
    for (const match of source.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(match[1]);
  }
  assert.ok(keys.size > 10);
  for (const lang of ["en", "de", "es", "fr", "ru"]) {
    const dict = JSON.parse(
      readFileSync(new URL(`../src/i18n/${lang}.json`, import.meta.url), "utf8"),
    ) as Record<string, string>;
    const missing = [...keys].filter((key) => !dict[key]);
    assert.deepEqual(missing, [], lang);
  }
});
