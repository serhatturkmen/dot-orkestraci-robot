import { useMemo, type ReactNode } from "react";

import { openUrl } from "@tauri-apps/plugin-opener";

type Align = "left" | "center" | "right" | null;

type Block =
  | { type: "code"; lang: string; text: string }
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "quote"; blocks: Block[] }
  | { type: "table"; align: Align[]; head: string[]; rows: string[][] }
  | { type: "hr" };

interface ListItem {
  text: string;
  nested: Block[];
}

const FENCE_OPEN = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
const FENCE_CLOSE = /^\s{0,3}(`{3,}|~{3,})\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const HR = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const QUOTE = /^\s{0,3}>\s?/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$/;
const HEADING_TAGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;

const INLINE =
  /(`[^`\n]+`|\*\*(?!\s)[^*\n]*\S\*\*|~~(?!\s)[^~\n]*\S~~|\*(?!\s)[^*\n]*\S\*|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>()]+)/g;

function indentOf(line: string): number {
  return (line.match(/^\s*/)?.[0] || "").replace(/\t/g, "  ").length;
}

function matchListItem(line: string) {
  const match = line.match(LIST_ITEM);
  if (!match) return null;
  const ordered = /\d/.test(match[2][0]);
  return {
    indent: indentOf(line),
    ordered,
    start: ordered ? parseInt(match[2], 10) || 1 : 1,
    text: match[3],
  };
}

function isTableStart(lines: string[], index: number): boolean {
  return (
    lines[index].includes("|") &&
    index + 1 < lines.length &&
    TABLE_SEPARATOR.test(lines[index + 1])
  );
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  return (
    FENCE_OPEN.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    LIST_ITEM.test(line) ||
    isTableStart(lines, index)
  );
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function parseAlign(cell: string): Align {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

function parseList(lines: string[], start: number): { block: Block; next: number } {
  const first = matchListItem(lines[start])!;
  const baseIndent = first.indent;
  const items: { text: string; nestedLines: string[] }[] = [];
  let current: { text: string; nestedLines: string[] } | null = null;
  let i = start;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      const next = i + 1 < lines.length ? matchListItem(lines[i + 1]) : null;
      if (next && (next.indent > baseIndent || next.ordered === first.ordered)) {
        i += 1;
        continue;
      }
      break;
    }

    const match = matchListItem(line);
    if (match) {
      if (match.indent <= baseIndent + 1 && match.ordered === first.ordered) {
        current = { text: match.text, nestedLines: [] };
        items.push(current);
        i += 1;
        continue;
      }
      if (match.indent > baseIndent && current) {
        const cut = Math.min(baseIndent + 2, indentOf(line));
        current.nestedLines.push(line.slice(cut));
        i += 1;
        continue;
      }
      break;
    }

    if (current && indentOf(line) > baseIndent) {
      if (isBlockStart(lines, i)) {
        const cut = Math.min(baseIndent + 2, indentOf(line));
        current.nestedLines.push(line.slice(cut));
      } else {
        current.text += "\n" + line.trim();
      }
      i += 1;
      continue;
    }

    break;
  }

  return {
    block: {
      type: "list",
      ordered: first.ordered,
      start: first.start,
      items: items.map((item) => ({
        text: item.text,
        nested: item.nestedLines.length ? parseBlocks(item.nestedLines.join("\n")) : [],
      })),
    },
    next: i,
  };
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fence = line.match(FENCE_OPEN);
    if (fence) {
      const marker = fence[1][0];
      const lang = (fence[2] || "").trim();
      const code: string[] = [];
      i += 1;
      while (i < lines.length) {
        const close = lines[i].match(FENCE_CLOSE);
        if (close && close[1][0] === marker) {
          i += 1;
          break;
        }
        code.push(lines[i]);
        i += 1;
      }
      blocks.push({ type: "code", lang, text: code.join("\n") });
      continue;
    }

    const heading = line.match(HEADING);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2].trim() });
      i += 1;
      continue;
    }

    if (HR.test(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        quoted.push(lines[i].replace(QUOTE, ""));
        i += 1;
      }
      blocks.push({ type: "quote", blocks: parseBlocks(quoted.join("\n")) });
      continue;
    }

    if (isTableStart(lines, i)) {
      const head = splitRow(lines[i]);
      const align = splitRow(lines[i + 1]).map(parseAlign);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: "table", head, align, rows });
      continue;
    }

    if (matchListItem(line)) {
      const parsed = parseList(lines, i);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    const paragraph: string[] = [];
    while (i < lines.length) {
      if (!lines[i].trim()) break;
      if (paragraph.length && isBlockStart(lines, i)) break;
      paragraph.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: "paragraph", text: paragraph.join("\n") });
  }

  return blocks;
}

function safeUrl(url: string): string | null {
  return /^(https?:\/\/|mailto:)/i.test(url) ? url : null;
}

function Link({ url, children }: { url: string; children: ReactNode }) {
  const href = safeUrl(url);
  if (!href) return <>{children}</>;
  return (
    <a
      className="md-link"
      href={href}
      rel="noreferrer noopener"
      onClick={(event) => {
        event.preventDefault();
        openUrl(href).catch(() => {
          window.open(href, "_blank", "noopener,noreferrer");
        });
      }}
    >
      {children}
    </a>
  );
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = new RegExp(INLINE.source, "g");
  let cursor = 0;
  let index = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text))) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;

    if (token.startsWith("`")) {
      nodes.push(
        <code className="inline-code" key={key}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith("~~")) {
      nodes.push(<del key={key}>{renderInline(token.slice(2, -2), key)}</del>);
    } else if (token.startsWith("*")) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), key)}</em>);
    } else if (token.startsWith("[")) {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (link) {
        nodes.push(
          <Link url={link[2]} key={key}>
            {renderInline(link[1], key)}
          </Link>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith("http")) {
      let url = token;
      let tail = "";
      while (/[.,;:!?]$/.test(url)) {
        tail = url.slice(-1) + tail;
        url = url.slice(0, -1);
      }
      nodes.push(
        <Link url={url} key={key}>
          {url}
        </Link>,
      );
      if (tail) nodes.push(tail);
    } else {
      nodes.push(token);
    }

    cursor = match.index + token.length;
  }

  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function renderBlocks(blocks: Block[], keyPrefix = "b"): ReactNode[] {
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (block.type) {
      case "code":
        return (
          <div className="code-wrap" key={key}>
            {block.lang ? <div className="code-lang">{block.lang}</div> : null}
            <pre className="code-block">
              <code>{block.text.replace(/^\n+|\n+$/g, "")}</code>
            </pre>
          </div>
        );
      case "heading": {
        const Tag = HEADING_TAGS[block.level - 1];
        return (
          <Tag className={`md-heading md-h${block.level}`} key={key}>
            {renderInline(block.text, key)}
          </Tag>
        );
      }
      case "paragraph":
        return (
          <p className="bubble-text md-p" key={key}>
            {renderInline(block.text, key)}
          </p>
        );
      case "list": {
        const items = block.items.map((item, itemIndex) => (
          <li key={`${key}-${itemIndex}`}>
            {renderInline(item.text, `${key}-${itemIndex}`)}
            {item.nested.length
              ? renderBlocks(item.nested, `${key}-${itemIndex}-n`)
              : null}
          </li>
        ));
        return block.ordered ? (
          <ol className="md-list" start={block.start} key={key}>
            {items}
          </ol>
        ) : (
          <ul className="md-list" key={key}>
            {items}
          </ul>
        );
      }
      case "quote":
        return (
          <blockquote className="md-quote" key={key}>
            {renderBlocks(block.blocks, key)}
          </blockquote>
        );
      case "table":
        return (
          <div className="md-table-wrap" key={key}>
            <table className="md-table">
              <thead>
                <tr>
                  {block.head.map((cell, cellIndex) => (
                    <th
                      className={block.align[cellIndex] ? `md-align-${block.align[cellIndex]}` : undefined}
                      key={cellIndex}
                    >
                      {renderInline(cell, `${key}-h${cellIndex}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td
                        className={
                          block.align[cellIndex] ? `md-align-${block.align[cellIndex]}` : undefined
                        }
                        key={cellIndex}
                      >
                        {renderInline(cell, `${key}-${rowIndex}-${cellIndex}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "hr":
        return <hr className="md-hr" key={key} />;
      default:
        return null;
    }
  });
}

export function Markdown({ text }: { text: string }) {
  const blocks = useMemo(() => parseBlocks(text || ""), [text]);
  return <>{renderBlocks(blocks)}</>;
}
