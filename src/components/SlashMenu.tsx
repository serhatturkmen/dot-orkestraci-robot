import type { SlashMatch } from "../slash";
import { t } from "../i18n";


interface SlashMenuProps {
  items: SlashMatch[];
  active: number;
  onPick: (item: SlashMatch) => void;
  onHover: (index: number) => void;
}

/** Input'un üstünde açılan eğik çizgi komut listesi. */
export function SlashMenu({ items, active, onPick, onHover }: SlashMenuProps) {
  if (items.length === 0) return null;

  return (
    <div className="slash-menu" onPointerDown={(event) => event.stopPropagation()}>
      <div className="slash-head">
        <span className="slash-title">{t("KOMUTLAR")}</span>
        <span className="slash-hint">{t("↑↓ seç · Enter uygula · Esc kapat")}</span>
      </div>
      <div className="slash-list">
        {items.map((item, index) => (
          <button
            key={item.command.name}
            className={`slash-item ${index === active ? "active" : ""}`}
            onMouseEnter={() => onHover(index)}
            onClick={() => onPick(item)}
            type="button"
          >
            <span className="slash-name">{item.command.name}</span>
            {item.command.args ? <span className="slash-args">{item.command.args}</span> : null}
            <span className="slash-desc">{t(item.command.description)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
