import { useEffect, useMemo, useRef, useState } from "react";
import { useKeyboard, useRenderer } from "@opentui/react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { decodeCalldata } from "../lib/decode.ts";
import { CalldataInputError, type DecodedCall } from "../lib/types.ts";
import { collectCollapsibleIds, flattenCall, type Row, type SegmentRole } from "./tree.ts";

const COLORS: Record<SegmentRole, { fg: string; bold?: boolean }> = {
  fn: { fg: "#7dcfff", bold: true },
  sig: { fg: "#7dcfff" },
  badge: { fg: "#565f89" },
  meta: { fg: "#565f89" },
  note: { fg: "#565f89" },
  error: { fg: "#f7768e" },
  name: { fg: "#e0af68" },
  type: { fg: "#565f89" },
  punct: { fg: "#565f89" },
  address: { fg: "#9ece6a" },
  number: { fg: "#7dcfff" },
  bytes: { fg: "#9aa5ce" },
  string: { fg: "#c0caf5" },
  bool: { fg: "#ff9e64" },
  command: { fg: "#bb9af7", bold: true },
  hint: { fg: "#bb9af7" },
  summary: { fg: "#565f89" },
};

const SELECTED_BG = "#2d3f76";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

type FocusZone = "calldata" | "context" | "tree";

/** Interactive decoder: calldata + target inputs above a navigable result tree. */
export default function App({ defaultTarget, defaultChainId }: { defaultTarget?: string; defaultChainId?: number }) {
  const renderer = useRenderer();
  const [calldata, setCalldata] = useState("");
  const [context, setContext] = useState(
    defaultTarget ? `${defaultTarget}:${defaultChainId ?? 1}` : defaultChainId && defaultChainId !== 1 ? `:${defaultChainId}` : "",
  );
  const [focus, setFocus] = useState<FocusZone>("calldata");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DecodedCall | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState(0);
  const [tick, setTick] = useState(0);
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);

  const rows: Row[] = useMemo(
    () => (result ? flattenCall(result, collapsed) : []),
    [result, collapsed],
  );

  // spinner animation while decoding
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setTick((n) => n + 1), 80);
    return () => clearInterval(t);
  }, [busy]);

  // keep the selected row inside the scrollbox viewport
  useEffect(() => {
    const sb = scrollRef.current;
    if (!sb) return;
    const vh = Math.max(1, sb.viewport?.height ?? 20);
    if (selected < sb.scrollTop) sb.scrollTop = selected;
    else if (selected >= sb.scrollTop + vh) sb.scrollTop = selected - vh + 1;
  }, [selected, rows.length]);

  const quit = () => {
    renderer.destroy();
    process.exit(0);
  };

  const toggleRow = (row: Row) => {
    if (row.marker === "leaf") return;
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(row.id)) next.delete(row.id);
      else next.add(row.id);
      return next;
    });
  };

  const submit = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const ctx = parseContext(context);
      if (ctx.error) throw new CalldataInputError(ctx.error);
      const call = await decodeCalldata(trimmed, {
        enrich: true,
        chainId: ctx.chainId,
        target: ctx.target,
      });
      setResult(call);
      setCollapsed(new Set());
      setSelected(0);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      setFocus("tree");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useKeyboard((key) => {
    if (key.name === "escape") quit();
    if (key.name === "tab") {
      setFocus((f) => (f === "calldata" ? "context" : f === "context" ? (result ? "tree" : "calldata") : "calldata"));
      return;
    }
    if (focus !== "tree" || rows.length === 0) return;

    const row = rows[selected];
    switch (key.name) {
      case "q":
        quit();
        break;
      case "up":
      case "k":
        setSelected((s) => Math.max(0, s - 1));
        break;
      case "down":
      case "j":
        setSelected((s) => Math.min(rows.length - 1, s + 1));
        break;
      case "pageup":
        setSelected((s) => Math.max(0, s - pageSize()));
        break;
      case "pagedown":
        setSelected((s) => Math.min(rows.length - 1, s + pageSize()));
        break;
      case "home":
      case "g":
        if (key.name === "g" && key.shift) setSelected(rows.length - 1);
        else setSelected(0);
        break;
      case "end":
        setSelected(rows.length - 1);
        break;
      case "return":
      case "space":
        if (row) toggleRow(row);
        break;
      case "right":
        if (row && row.marker === "collapsed") toggleRow(row);
        break;
      case "left":
        if (row && row.marker === "expanded") toggleRow(row);
        else if (row?.parentId) {
          const idx = rows.findIndex((r) => r.id === row.parentId);
          if (idx >= 0) setSelected(idx);
        }
        break;
      case "e":
        setCollapsed(new Set());
        break;
      case "c":
        if (result) {
          setCollapsed(new Set(collectCollapsibleIds(result)));
          setSelected(0);
        }
        break;
      case "i":
        setFocus("calldata");
        break;
    }
  });

  const pageSize = () => Math.max(1, (scrollRef.current?.viewport?.height ?? 20) - 1);

  // selection index must survive row-count changes (collapse/expand)
  useEffect(() => {
    if (selected >= rows.length && rows.length > 0) setSelected(rows.length - 1);
  }, [rows.length, selected]);

  const statusLine = busy
    ? `${SPINNER[tick % SPINNER.length]} decoding — signatures · tokens · prices…`
    : error
      ? `✗ ${error}`
      : result
        ? `${result.byteLength} bytes · source: ${result.source}${result.exact ? " ✓" : ""} · ${rows.length} rows`
        : "paste calldata above and press enter";

  const helpLine =
    focus === "tree"
      ? "↑↓/jk move · ←→ collapse/expand · enter toggle · e/c all · i input · tab cycle · q/esc quit"
      : "enter decode · tab cycle focus · esc quit";

  return (
    <box style={{ flexDirection: "column", flexGrow: 1 }}>
      <box
        title="calldata"
        style={{ border: true, borderColor: focus === "calldata" ? "#7aa2f7" : "#3b4261", height: 3 }}
      >
        <input
          value={calldata}
          focused={focus === "calldata"}
          onInput={setCalldata}
          onSubmit={() => void submit(calldata)}
          placeholder="0x… paste any calldata"
        />
      </box>
      <box
        title="target (optional 0xaddress:chainId)"
        style={{ border: true, borderColor: focus === "context" ? "#7aa2f7" : "#3b4261", height: 3 }}
      >
        <input
          value={context}
          focused={focus === "context"}
          onInput={setContext}
          onSubmit={() => void submit(calldata)}
          placeholder="0xA0b8…eB48:1 — enables token symbols + USD values"
        />
      </box>

      <scrollbox
        ref={scrollRef}
        focused={focus === "tree"}
        style={{
          flexGrow: 1,
          border: true,
          borderColor: focus === "tree" ? "#7aa2f7" : "#3b4261",
          rootOptions: { flexGrow: 1 },
        }}
        title="decoded"
      >
        {rows.length === 0 ? (
          <text fg="#565f89">
            {"  Decoded calldata appears here.\n  Nested calls (multicall, Safe, ERC-4337, routers) become collapsible branches."}
          </text>
        ) : (
          rows.map((row, i) => (
            <text
              key={row.id}
              bg={i === selected && focus === "tree" ? SELECTED_BG : undefined}
              onMouseDown={() => {
                setFocus("tree");
                setSelected(i);
              }}
            >
              <span fg="#565f89">
                {"  ".repeat(row.depth) + (row.marker === "leaf" ? "  " : row.marker === "expanded" ? "▾ " : "▸ ")}
              </span>
              {row.segments.map((seg, j) => {
                const c = COLORS[seg.role];
                return c.bold ? (
                  <b key={j} fg={c.fg}>
                    {seg.text}
                  </b>
                ) : (
                  <span key={j} fg={c.fg}>
                    {seg.text}
                  </span>
                );
              })}
            </text>
          ))
        )}
      </scrollbox>

      <text fg={error && !busy ? "#f7768e" : "#9aa5ce"}> {statusLine}</text>
      <text fg="#565f89"> {helpLine}</text>
    </box>
  );
}

/** Parse the target field: `0xaddress`, `0xaddress:chainId`, or `:chainId`. */
function parseContext(s: string): { chainId: number; target?: string; error?: string } {
  const trimmed = s.trim();
  if (!trimmed) return { chainId: 1 };
  const m = trimmed.match(/^(0x[0-9a-fA-F]{40})?:?(\d+)?$/);
  if (!m || (!m[1] && !m[2])) {
    return { chainId: 1, error: "target must be 0xaddress, 0xaddress:chainId, or :chainId" };
  }
  return { chainId: m[2] ? Number(m[2]) : 1, target: m[1] };
}
