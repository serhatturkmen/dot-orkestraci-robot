import { useEffect, useRef, useState } from "react";

import type { BoardPage, PageTheme } from "../types";
import { PAGE_THEMES } from "../types";
import {
  IconChevron,
  IconGrid,
  IconMore,
  IconPencil,
  IconPlus,
  IconTrash,
} from "./Icons";
import { t } from "../i18n";


interface PageBarProps {
  pages: BoardPage[];
  activePage: string;
  counts: Record<string, number>;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onTheme: (id: string, theme: PageTheme) => void;
  onDelete: (id: string) => void;
  onNewSession: () => void;
  onTidy: () => void;
}

/** TopBar'ın altındaki sayfa şeridi (pagination). */
export function PageBar({
  pages,
  activePage,
  counts,
  onSelect,
  onAdd,
  onRename,
  onTheme,
  onDelete,
  onNewSession,
  onTidy,
}: PageBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);

  const index = Math.max(0, pages.findIndex((page) => page.id === activePage));
  const current = pages[index];

  useEffect(() => {
    if (renaming) inputRef.current?.select();
  }, [renaming]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  // Aktif sekme şeridin dışında kalmasın.
  useEffect(() => {
    const wrap = tabsRef.current;
    if (!wrap) return;
    const active = wrap.querySelector<HTMLElement>(".pager-tab.active");
    if (!active) return;
    const left = active.offsetLeft - 8;
    const right = active.offsetLeft + active.offsetWidth + 8;
    if (left < wrap.scrollLeft) wrap.scrollTo({ left, behavior: "smooth" });
    else if (right > wrap.scrollLeft + wrap.clientWidth) {
      wrap.scrollTo({ left: right - wrap.clientWidth, behavior: "smooth" });
    }
  }, [activePage, pages.length]);

  const startRename = () => {
    if (!current) return;
    setDraft(current.name);
    setRenaming(true);
    setMenuOpen(false);
  };

  const commitRename = () => {
    const value = draft.trim();
    if (current && value && value !== current.name) onRename(current.id, value);
    setRenaming(false);
  };

  const go = (delta: number) => {
    const next = pages[index + delta];
    if (next) onSelect(next.id);
  };

  return (
    <div className="pagebar">
      <div className="pager">
        <button
          className="pager-arrow"
          onClick={() => go(-1)}
          disabled={index <= 0}
          title={t("Önceki sayfa")}
        >
          <IconChevron size={13} className="flip" />
        </button>

        {renaming ? (
          <input
            ref={inputRef}
            className="pager-input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === "Enter") commitRename();
              if (event.key === "Escape") setRenaming(false);
            }}
          />
        ) : (
          <div className="pager-tabs" ref={tabsRef}>
            {pages.map((page, position) => (
              <button
                key={page.id}
                className={`pager-tab theme-${page.theme} ${page.id === activePage ? "active" : ""}`}
                onClick={() => onSelect(page.id)}
                onDoubleClick={() => {
                  setDraft(page.name);
                  setRenaming(true);
                }}
                title={`${page.name} · ${page.kind === "company" ? t("şirket portalı") : `${counts[page.id] ?? 0} kart`}`}
              >
                <span className="pager-dot" />
                <span className="pager-num">{position + 1}</span>
                <span className="pager-name">{page.name}</span>
                {page.kind === "company" ? <span className="pager-company">{t("ŞP")}</span> : null}
                {counts[page.id] ? <span className="pager-count">{counts[page.id]}</span> : null}
              </button>
            ))}
          </div>
        )}

        <button
          className="pager-arrow"
          onClick={() => go(1)}
          disabled={index >= pages.length - 1}
          title={t("Sonraki sayfa")}
        >
          <IconChevron size={13} />
        </button>

        <span className="pager-sep" />

        <button className="pager-icon" onClick={onAdd} title={t("Yeni sayfa")}>
          <IconPlus size={14} />
        </button>

        <div className="pager-menu-wrap">
          <button
            className={`pager-icon ${menuOpen ? "open" : ""}`}
            onClick={() => setMenuOpen((value) => !value)}
            title={t("Sayfa menüsü")}
          >
            <IconMore size={15} />
          </button>

          {menuOpen ? (
            <>
              <div className="menu-backdrop" onPointerDown={() => setMenuOpen(false)} />
              <div className="pager-menu" onPointerDown={(event) => event.stopPropagation()}>
                <button className="menu-item" onClick={startRename}>
                  <IconPencil size={13} />
                  {" "}{t("Sayfayı yeniden adlandır")}{" "}</button>
                {current?.kind === "company" || current?.kind === "release" ? null : (
                  <>
                    <button
                      className="menu-item"
                      onClick={() => {
                        setMenuOpen(false);
                        onNewSession();
                      }}
                    >
                      <IconPlus size={13} />
                      {" "}{t("Bu sayfada yeni oturum")}{" "}</button>
                    <button
                      className="menu-item"
                      onClick={() => {
                        setMenuOpen(false);
                        onTidy();
                      }}
                    >
                      <IconGrid size={13} />
                      {" "}{t("Kartları hizala")}{" "}</button>
                  </>
                )}

                <div className="menu-sep" />
                <div className="menu-label">{t("SAYFA TEMASI")}</div>
                <div className="theme-grid">
                  {PAGE_THEMES.map((item) => (
                    <button
                      key={item.id}
                      className={`theme-chip theme-${item.id} ${
                        current?.theme === item.id ? "active" : ""
                      }`}
                      title={t(item.label)}
                      onClick={() => {
                        if (current) onTheme(current.id, item.id);
                        setMenuOpen(false);
                      }}
                    >
                      <span className="theme-dot" />
                    </button>
                  ))}
                </div>

                {current?.kind === "company" ? null : (
                  <>
                    <div className="menu-sep" />
                    <button
                      className="menu-item danger"
                      onClick={() => {
                        setMenuOpen(false);
                        if (current) onDelete(current.id);
                      }}
                    >
                      <IconTrash size={13} />
                      {" "}{t("Sayfayı sil")}{" "}</button>
                  </>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>

      {current ? (
        <div className="pagebar-meta">
          <span className="pagebar-dot theme-dot" data-theme={current.theme} />
          <span className="pagebar-name">{current.name}</span>
          <span className="pagebar-count">{counts[current.id] ?? 0} {" "}{t("kart")}</span>
        </div>
      ) : null}
    </div>
  );
}
