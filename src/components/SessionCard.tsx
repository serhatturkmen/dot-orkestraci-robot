import { useEffect, useRef, useState } from "react";
import { openPath } from "@tauri-apps/plugin-opener";

import { IS_TAURI, fmtInt, fmtRelative, shorten } from "../api";
import { snapSize, snapToGrid } from "../layout";
import type { BoardPage, Session } from "../types";
import {
  IconCopy,
  IconFolder,
  IconMessage,
  IconMore,
  IconPages,
  IconPencil,
  IconTerminal,
  IconTrash,
} from "./Icons";
import { t } from "../i18n";


interface SessionCardProps {
  session: Session;
  /** Ok tuşlarıyla gezinmede seçili kart. */
  selected: boolean;
  snap: number;
  /** Izgara adımı (noktalar arası mesafe). */
  step: number;
  maxW: number;
  maxH: number;
  /** Kartın tuval içinde kalabileceği koordinat aralığı. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  onSelect: () => void;
  onOpen: () => void;
  onMove: (x: number, y: number) => void;
  onResize: (w: number, h: number) => void;
  onRename: (name: string) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onDelete: () => void;
  onOpenTerminal: () => void;
  /** Kartın taşınabileceği diğer sayfalar. */
  pages: BoardPage[];
  onMoveToPage: (pageId: string) => void;
}

const MIN_W = 300;
const MIN_H = 168;

const SIZE_PRESETS: { label: string; w: number; h: number }[] = [
  { label: "Küçük", w: 320, h: 192 },
  { label: "Orta", w: 416, h: 256 },
  { label: "Büyük", w: 640, h: 448 },
];

export function SessionCard({
  session,
  selected,
  snap,
  step,
  maxW,
  maxH,
  minX,
  minY,
  maxX,
  maxY,
  onSelect,
  onOpen,
  onMove,
  onResize,
  onRename,
  onDuplicate,
  onRemove,
  onDelete,
  onOpenTerminal,
  pages,
  onMoveToPage,
}: SessionCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(session.name);
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);

  useEffect(() => {
    setDraftName(session.name);
  }, [session.name]);

  // ------------------------------------------------------------------
  const startDrag = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    // Şirket portalı kartları sabittir: taşınamaz, boyutlandırılamaz.
    if (session.locked) return;
    const target = event.target as HTMLElement;
    if (
      target.closest("button") ||
      target.closest("input") ||
      target.closest(".card-menu") ||
      target.closest(".resize-grip")
    )
      return;
    if (editing) return;

    event.preventDefault();
    const el = cardRef.current;
    if (!el) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const originX = session.x;
    const originY = session.y;
    let moved = false;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      moved = true;
      setDragging(true);
      let nx = snapToGrid(originX + dx, step > 1 ? step : snap);
      let ny = snapToGrid(originY + dy, step > 1 ? step : snap);
      // Tuval dışına çıkmayı engelle (1 cm dış boşluk korunur).
      nx = Math.min(Math.max(nx, minX), maxX);
      ny = Math.min(Math.max(ny, minY), maxY);
      el.style.left = `${nx}px`;
      el.style.top = `${ny}px`;
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      setDragging(false);
      if (!moved) return;
      const nx = parseFloat(el.style.left || `${originX}`);
      const ny = parseFloat(el.style.top || `${originY}`);
      // React'in stilleri yeniden yazabilmesi için DOM'u eski hâline döndür;
      // aksi hâlde kart görsel olarak bırakıldığı yerde kalır (üst üste binme).
      el.style.left = `${originX}px`;
      el.style.top = `${originY}px`;
      onMove(nx, ny);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const startResize = (event: React.PointerEvent) => {
    if (session.locked) return;
    event.preventDefault();
    event.stopPropagation();
    const el = cardRef.current;
    if (!el) return;
    setResizing(true);
    const startX = event.clientX;
    const startY = event.clientY;
    const originW = session.w;
    const originH = session.h;
    const originX = session.x;
    const originY = session.y;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const edgeW = Math.max(MIN_W, maxX + originW - originX);
      const edgeH = Math.max(MIN_H, maxY + originH - originY);
      const limitW = Math.max(MIN_W, Math.min(maxW, edgeW));
      const limitH = Math.max(MIN_H, Math.min(maxH, edgeH));
      const rawW = originW + (moveEvent.clientX - startX);
      const rawH = originH + (moveEvent.clientY - startY);
      // Kare kare: sağ/alt kenar ızgara çizgisine oturur.
      let w = snapSize(originX, Math.min(rawW, limitW), step, MIN_W);
      let h = snapSize(originY, Math.min(rawH, limitH), step, MIN_H);
      if (w > limitW) w = Math.max(MIN_W, limitW);
      if (h > limitH) h = Math.max(MIN_H, limitH);
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    };
    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      setResizing(false);
      const w = Math.max(MIN_W, parseFloat(el.style.width || `${originW}`));
      const h = Math.max(MIN_H, parseFloat(el.style.height || `${originH}`));
      // DOM'u eski boyuta döndür ki React yeni boyutu yazsın.
      el.style.width = `${originW}px`;
      el.style.height = `${originH}px`;
      onResize(w, h);
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  // ------------------------------------------------------------------
  const commitName = () => {
    const value = draftName.trim();
    setEditing(false);
    if (value && value !== session.name) onRename(value);
    else setDraftName(session.name);
  };

  // Durum etiketi yalnızca turun durumuna bakar; süreç canlı olsa bile tur
  // bittiyse "ÇALIŞIYOR" denmez (sohbet penceresiyle aynı ölçüt).
  const statusLabel =
    session.status === "running"
      ? t("ÇALIŞIYOR")
      : session.status === "error"
        ? t("HATA")
        : session.status === "done"
          ? t("TAMAM")
          : t("BEKLEMEDE");

  const statusClass = session.status;

  const preview = session.lastPreview || t("Sohbeti açmak için çift tıkla");
  const terminalTail = session.terminal
    ? (session.terminalLog || []).slice(-7).join("\n")
    : "";

  return (
    <div
      ref={cardRef}
      data-session-id={session.id}
      className={`card ${statusClass} ${selected ? "selected" : ""} ${dragging ? "dragging" : ""} ${
        resizing ? "resizing" : ""
      } ${session.locked ? "locked" : ""} ${session.terminal ? "terminal-card" : ""}`}
      style={{ left: session.x, top: session.y, width: session.w, height: session.h }}
      onPointerDown={(event) => {
        if (event.button === 0) onSelect();
        startDrag(event);
      }}
      onDoubleClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!session.locked) setMenuOpen(true);
      }}
    >
      <div className={`card-strip strip-${session.accent}`} />

      <div className="card-inner">
        <div className="card-head">
          <span className={`dot dot-${session.accent}`} />
          {editing ? (
            <input
              className="card-title-input"
              autoFocus
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              onBlur={commitName}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitName();
                if (event.key === "Escape") {
                  setDraftName(session.name);
                  setEditing(false);
                }
              }}
              onPointerDown={(event) => event.stopPropagation()}
            />
          ) : (
            <span className="card-title" title={session.name}>
              {session.name}
            </span>
          )}
          <span className={`pill ${statusClass}`}>{statusLabel}</span>
          {session.locked ? (
            <span className="card-lock" title={t("Şirket portalı kartı · sabit")}>
              {session.agentRole ? session.agentRole.toUpperCase() : t("SABİT")}
            </span>
          ) : (
            <>
              <button
                className="icon-btn sm card-del"
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete();
                }}
                title={t("Oturumu sil")}
              >
                <IconTrash size={14} />
              </button>
              <button
                className="icon-btn sm"
                onClick={(event) => {
                  event.stopPropagation();
                  setMenuOpen((value) => !value);
                }}
                title={t("Menü")}
              >
                <IconMore size={15} />
              </button>
            </>
          )}
        </div>

        <div className="card-cwd" title={session.cwd}>
          <IconFolder size={12} />
          <span>{shorten(session.cwd || "—", 60)}</span>
        </div>

        {session.terminal ? (
          <pre className={`card-terminal ${terminalTail ? "" : "placeholder"}`}>
            {terminalTail || t("Komut çalıştırmak için çift tıkla")}
          </pre>
        ) : (
          <div
            className={`card-preview ${session.lastRole === "user" ? "user" : ""} ${
              session.lastPreview ? "" : "placeholder"
            }`}
          >
            {preview}
          </div>
        )}

        <div className="card-foot">
          <span className="card-meta">{session.model || t("varsayılan model")}</span>
          <span className="card-meta">·</span>
          <span className="card-meta">{fmtInt(session.outputs)} {" "}{t("çıktı")}</span>
          <span className="card-foot-spacer" />
          <span className="card-meta">{fmtRelative(session.lastActivity)}</span>
          <button
            className="ghost-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpen();
            }}
          >
            {session.terminal ? t("Terminal") : session.locked ? t("Sohbet") : t("Aç")}
          </button>
        </div>
      </div>

      {session.locked ? null : (
      <div className="resize-grip" onPointerDown={startResize} title={t("Boyutlandır")}>
        <svg width="14" height="14" viewBox="0 0 14 14">
          <path d="M13 5 5 13M13 9.5 9.5 13" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </div>
      )}

      {menuOpen && !session.locked ? (
        <>
          <div
            className="menu-backdrop"
            onPointerDown={() => {
              setMenuOpen(false);
              setMoveOpen(false);
            }}
          />
          <div className="card-menu" onPointerDown={(event) => event.stopPropagation()}>
            <div className="menu-icons">
              <button
                className="menu-icon-btn"
                title={t("Sohbeti aç")}
                onClick={() => { setMenuOpen(false); onOpen(); }}
              >
                <IconMessage size={16} />
              </button>
              <button
                className="menu-icon-btn"
                title={t("Yeniden adlandır")}
                onClick={() => { setMenuOpen(false); setEditing(true); }}
              >
                <IconPencil size={16} />
              </button>
              <button
                className="menu-icon-btn"
                title={t("Klasörü aç")}
                onClick={() => {
                  setMenuOpen(false);
                  if (IS_TAURI) openPath(session.cwd).catch(() => undefined);
                }}
              >
                <IconFolder size={16} />
              </button>
              <button
                className="menu-icon-btn"
                title={t("Terminalde sürdür")}
                onClick={() => { setMenuOpen(false); onOpenTerminal(); }}
              >
                <IconTerminal size={16} />
              </button>
              <button
                className="menu-icon-btn"
                title={t("Kartı kopyala")}
                onClick={() => { setMenuOpen(false); onDuplicate(); }}
              >
                <IconCopy size={16} />
              </button>
            </div>

            <div className="menu-sep" />
            <div className="menu-label">{t("Boyut")}</div>
            <div className="menu-sizes">
              {SIZE_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  className="menu-size-btn"
                  onClick={() => {
                    setMenuOpen(false);
                    onResize(preset.w, preset.h);
                  }}
                >
                  {t(preset.label)}
                </button>
              ))}
            </div>

            <div className="menu-sep" />
            {pages.length > 1 ? (
              <>
                <button
                  className={`menu-item ${moveOpen ? "open" : ""}`}
                  onClick={() => setMoveOpen((value) => !value)}
                >
                  <IconPages size={13} />
                  {" "}{t("Sayfaya taşı")}{" "}<span className="menu-item-end">{moveOpen ? "▴" : "▾"}</span>
                </button>
                {moveOpen ? (
                  <div className="menu-pages">
                    {pages
                      .filter(
                        (page) =>
                          page.id !== session.page &&
                          page.kind !== "company" &&
                          page.kind !== "release",
                      )
                      .map((page) => (
                        <button
                          key={page.id}
                          className="menu-page-btn"
                          onClick={() => {
                            setMenuOpen(false);
                            setMoveOpen(false);
                            onMoveToPage(page.id);
                          }}
                        >
                          <span className={`page-swatch theme-${page.theme}`} />
                          {page.name}
                        </button>
                      ))}
                  </div>
                ) : null}
                <div className="menu-sep" />
              </>
            ) : null}
            <button className="menu-item" onClick={() => { setMenuOpen(false); onRemove(); }}>
              {" "}{t("Panodan kaldır")}{" "}</button>
            <button className="menu-item danger" onClick={() => { setMenuOpen(false); onDelete(); }}>
              <IconTrash size={13} />
              {" "}{t("Oturumu tamamen sil…")}{" "}</button>
          </div>
        </>
      ) : null}
    </div>
  );
}
