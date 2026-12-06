import test from "node:test";
import assert from "node:assert/strict";

import { ACTIVE_WINDOW_MS, reconcileStatus } from "../src/sync.ts";
import type { SessionActivity } from "../src/sync.ts";
import type { Session, Status } from "../src/types.ts";

/** Test için yalnızca ilgili alanları taşıyan sahte oturum. */
function session(status: Status, overrides: Partial<Session> = {}): Session {
  return {
    id: "s1",
    name: "Test",
    cwd: "/tmp",
    model: "",
    permissionMode: "auto",
    accent: "violet",
    page: "p1",
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    createdAt: 0,
    lastActivity: 0,
    status,
    started: true,
    unread: 0,
    lastPreview: "",
    lastRole: "",
    outputs: 0,
    pinned: false,
    agentRole: "",
    locked: false,
    terminal: false,
    terminalLog: [],
    ...overrides,
  };
}

function activity(overrides: Partial<SessionActivity> = {}): SessionActivity {
  return {
    id: "s1",
    modifiedMs: 0,
    lastKind: "",
    externalHeadless: false,
    externalInteractive: false,
    ...overrides,
  };
}

const NOW = 1_800_000_000_000;

test("canlı dor süreci durumu çalışıyor yapar", () => {
  assert.equal(reconcileStatus(session("idle"), true, activity(), NOW), "running");
  assert.equal(reconcileStatus(session("running"), true, activity(), NOW), null);
});

test("süreç bitmiş ama durum running kalmışsa transkript sonuna göre karar verir", () => {
  // Son kayıt Claude'un tamamlanmış yanıtı: tur bitmiş.
  assert.equal(
    reconcileStatus(session("running"), false, activity({ lastKind: "assistant" }), NOW),
    "done",
  );
  // Son kayıt kullanıcı mesajı/tool sonucu: yanıt yok, oturum beklemede.
  assert.equal(
    reconcileStatus(session("running"), false, activity({ lastKind: "user" }), NOW),
    "idle",
  );
  // Transkript hiç yok: süreç de yok, beklemede.
  assert.equal(reconcileStatus(session("running"), false, activity(), NOW), "idle");
});

test("dışarıda çalışan headless süreç oturumu çalışıyor gösterir", () => {
  const stale = activity({ modifiedMs: NOW - 10 * 60_000, lastKind: "user", externalHeadless: true });
  assert.equal(reconcileStatus(session("idle"), false, stale, NOW), "running");
  assert.equal(reconcileStatus(session("error"), false, stale, NOW), "running");
});

test("etkileşimli terminal oturumu yanıt yazılana kadar çalışıyor sayılır", () => {
  const interactive = activity({ lastKind: "user", externalInteractive: true });
  assert.equal(reconcileStatus(session("idle"), false, interactive, NOW), "running");
  // Yanıt yazıldıysa terminal açık kalsa bile tur bitmiştir.
  assert.equal(
    reconcileStatus(session("running"), false, activity({ lastKind: "assistant", externalInteractive: true }), NOW),
    "done",
  );
});

test("süreç görünmese de taze transkript etkinliği çalışıyor sayılır", () => {
  const fresh = activity({ modifiedMs: NOW - ACTIVE_WINDOW_MS / 2, lastKind: "user" });
  assert.equal(reconcileStatus(session("idle"), false, fresh, NOW), "running");
  // Yalnızca tamamlanmış asistan kaydı varsa bu bir çalışma işareti değildir.
  const finished = activity({ modifiedMs: NOW - 1_000, lastKind: "assistant" });
  assert.equal(reconcileStatus(session("idle"), false, finished, NOW), "done");
});

test("tamamlanmış geçmişi olan içe aktarılmış oturum beklemede kalmaz", () => {
  assert.equal(
    reconcileStatus(session("idle"), false, activity({ lastKind: "assistant" }), NOW),
    "done",
  );
});

test("gerçek hata durumu korunur", () => {
  assert.equal(reconcileStatus(session("error"), false, activity({ lastKind: "user" }), NOW), null);
  assert.equal(reconcileStatus(session("error"), false, activity(), NOW), null);
});

test("tamam durumu gereksiz yere değiştirilmez", () => {
  assert.equal(reconcileStatus(session("done"), false, activity({ lastKind: "assistant" }), NOW), null);
});

test("terminal kartlarına dokunulmaz", () => {
  assert.equal(
    reconcileStatus(session("idle", { terminal: true }), false, activity({ lastKind: "assistant" }), NOW),
    null,
  );
});
