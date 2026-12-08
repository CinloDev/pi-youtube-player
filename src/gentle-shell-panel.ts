import activatePlayer from "./index.js";
import { YouTubePlayerService } from "./player-service.js";
import type { IYouTubePlayerService, QueueTrack } from "./types.js";

type Player = Pick<IYouTubePlayerService,
  "getState" | "on" | "previous" | "togglePlay" | "next" |
  "toggleRepeat" | "setVolume" | "toggleShuffle" | "togglePip" | "playQueueIndex"
>;
type Theme = {
  fg(role: "accent" | "dim" | "muted" | "text", text: string): string;
  bg(role: "selectedBg", text: string): string;
  inverse(text: string): string;
  bold(text: string): string;
};
type SessionContext = { hasUI: boolean; ui: { theme: Theme } };
type PanelAPI = {
  on(event: "session_start" | "session_shutdown", listener: (event: unknown, ctx: SessionContext) => void | Promise<void>): void;
};
type Click = { type: string; button: string; x: number; y: number; wheelDelta?: number };

// --- Local terminal text utils -------------------------------------------
// pi-tui cannot be imported from an installed package: node refuses type
// stripping for files under node_modules, and Gentle Shell ships only `.ts`
// sources. These small helpers cover what the rail needs (patterns follow the
// well-known strip-ansi / is-fullwidth-code-point implementations).
const ANSI_PATTERN = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g;

export function stripTerminalSequences(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

function isFullWidth(codePoint: number): boolean {
  if (codePoint < 0x1100) return false;
  return (
    codePoint <= 0x115f ||
    codePoint === 0x2329 || codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3041 && codePoint <= 0x33ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0xa4c6) ||
    (codePoint >= 0xa960 && codePoint <= 0xa97c) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code === 0 || /\p{M}/u.test(char)) return 0;
  return isFullWidth(code) ? 2 : 1;
}

export function visibleWidth(text: string): number {
  let width = 0;
  for (const char of stripTerminalSequences(text)) width += charWidth(char);
  return width;
}

export function truncateToWidth(text: string, maxWidth: number, ellipsis = "..."): string {
  if (maxWidth < 1) return "";
  if (visibleWidth(text) <= maxWidth) return text;
  const target = Math.max(0, maxWidth - visibleWidth(ellipsis));
  let out = "";
  let width = 0;
  let sgrOpen = false;
  const close = () => (sgrOpen ? "\u001B[0m" : "");
  for (const chunk of text.split(/(\u001B\[[0-9;?]*[ -/]*[@-~])/)) {
    if (!chunk) continue;
    if (chunk.startsWith("\u001B")) {
      out += chunk;
      // A lone reset closes; any other SGR sequence leaves styling open.
      sgrOpen = !/^\u001B\[(0?m|39;49m?|22;39m)$/.test(chunk);
      continue;
    }
    for (const char of chunk) {
      if (/\p{M}/u.test(char)) {
        out += char;
        continue;
      }
      if (width + charWidth(char) > target) return out + (out ? ellipsis : "") + close();
      out += char;
      width += charWidth(char);
    }
  }
  return out;
}

function time(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

function volumePercent(volume: number): number {
  return Number.isFinite(volume) ? Math.max(0, Math.min(100, Math.round(volume > 1 ? volume : volume * 100))) : 0;
}

function clean(text: unknown): string {
  return stripTerminalSequences(typeof text === "string" ? text : "").replace(/\p{Cc}|\p{Zl}|\p{Zp}/gu, " ").trim();
}

const MAX_QUEUE_ROWS = 8;

export function createYouTubePanelProvider(player: Player, getTheme: () => Theme) {
  return {
    id: "cinlodev.youtube-player",
    label: "YouTube Player",
    create({ requestRender }: { requestRender: () => void }) {
      let hitboxes: { x: number; y: number; end: number; action: () => void }[] = [];
      let queueScrollOffset = 0;
      const invalidate = () => { hitboxes = []; };
      const unsubscribe = player.on("stateChange", requestRender);
      return {
        rail: {
          invalidate,
          render(width: number): string[] {
            invalidate();
            if (width < 1) return [];
            const theme = getTheme();
            const state = player.getState();
            const connected = state.connectedClients > 0 && state.status !== "disconnected";
            // Leave room for the host card's own inner gutter as well as the rail width.
            const inner = width >= 24 ? width - 2 : width;
            const clip = (text: string) => truncateToWidth(text, inner);
            // Browser-provided metadata is plain, single-line terminal text.
            const title = clean(state.title);
            const artist = clean(state.artist);
            const name = state.platform === "music" ? "YouTube Music" : "YouTube";
            const lines = [theme.bold(theme.fg("accent", clip(`♫ ${name}`)))];
            if (!connected) return [...lines, theme.fg("muted", clip("YouTube disconnected"))];

            const heading = "♪ Now playing";
            const rule = Math.max(0, inner - visibleWidth(heading) - 1);
            lines.push(`${theme.bold(theme.fg("muted", clip(heading)))}${rule ? ` ${theme.fg("dim", "─".repeat(rule))}` : ""}`);
            if (inner >= 24) lines.push("");

            // Cover block: real artwork when the service has it, vinyl marker otherwise.
            const playing = state.status === "playing";
            const art = Boolean(state.thumbnailUrl || state.thumbnailPath || state.thumbnailBase64);
            const box = ["┌─────┐", art ? "│ ▣   │" : "│  o  │", "└─────┘"];
            const statusIcon = playing ? "▶" : "Ⅱ";
            const titleLine = `${statusIcon} ${title || "Nothing playing"}`;
            if (inner >= 34) {
              const textWidth = inner - 9;
              lines.push(`${box[0]}  ${theme.bold(theme.fg("accent", truncateToWidth(titleLine, textWidth)))}`);
              lines.push(`${box[1]}  ${theme.fg("muted", truncateToWidth(artist, textWidth))}`);
              lines.push(box[2]);
            } else {
              // The 7-column frame never fits a narrower rail; keep a one-cell marker instead.
              if (inner >= 7) lines.push(...box);
              const marker = inner >= 7 ? "" : `${art ? "▣" : "o"} `;
              lines.push(theme.bold(theme.fg("accent", clip(marker + titleLine))));
              if (artist) lines.push(theme.fg("muted", clip(artist)));
            }
            if (inner >= 24) lines.push("");

            const duration = Number.isFinite(state.duration) ? Math.max(0, state.duration) : 0;
            const elapsed = Number.isFinite(state.currentTime) ? Math.max(0, state.currentTime) : 0;
            const current = time(elapsed);
            const total = duration ? time(duration) : "–";
            const barWidth = inner - visibleWidth(current) - visibleWidth(total) - 2;
            if (barWidth >= 3) {
              const filled = duration > 0 ? Math.round(Math.min(1, elapsed / duration) * barWidth) : 0;
              const meter = `${theme.fg("accent", "━".repeat(filled))}${theme.fg("dim", "─".repeat(barWidth - filled))}`;
              lines.push(`${theme.fg("text", current)} ${meter} ${theme.fg("muted", total)}`);
            } else {
              const times = `${current} / ${total}`;
              lines.push(theme.fg("muted", clip(visibleWidth(times) <= inner ? times : current)));
            }
            if (inner >= 24) lines.push("");

            type Item = { plain: string; styled: string; action?: () => void };
            // Only *Bg tokens are valid backgrounds (a foreground token throws).
            // The primary and lit controls use the selection background; the rest
            // use inverse video so every button keeps a solid block in any theme.
            const chip = (content: string, action: () => void, primary = false, active = false): Item => {
              const plain = inner >= 3 ? ` ${content} ` : content;
              const styled = primary
                ? theme.bold(theme.bg("selectedBg", plain))
                : active
                  ? theme.bg("selectedBg", plain)
                  : theme.inverse(plain);
              return { plain, styled, action };
            };
            const drawControls = (items: Item[], gap: string) => {
              const gapWidth = visibleWidth(gap);
              let row: Item[] = [];
              let columns = 0;
              const flush = () => {
                if (!row.length) return;
                let x = Math.max(0, Math.floor((inner - columns) / 2));
                // Style the padding so the host never trims it apart from its hitbox.
                const pad = x ? theme.fg("text", " ".repeat(x)) : "";
                const body = row.map(item => {
                  const end = Math.min(inner, x + visibleWidth(item.plain.trimEnd()));
                  if (item.action) hitboxes.push({ x, y: lines.length, end, action: item.action });
                  x += visibleWidth(item.plain) + gapWidth;
                  return item.styled;
                }).join(gap);
                // A chip is never narrower than its glyph: trim the row, never the rail.
                lines.push(truncateToWidth(pad + body, inner));
                row = [];
                columns = 0;
              };
              for (const item of items) {
                const size = visibleWidth(item.plain);
                if (columns && columns + gapWidth + size > inner) flush();
                columns += (row.length ? gapWidth : 0) + size;
                row.push(item);
              }
              flush();
            };

            const wide = inner >= 33;
            const transportLabel = (glyph: string, label: string) => (wide ? `${glyph} ${label}` : glyph);
            drawControls([
              chip(transportLabel("≪", "Prev"), () => player.previous()),
              chip(transportLabel(playing ? "Ⅱ" : "▶", playing ? "Pause" : "Play"), () => player.togglePlay(), true),
              chip(transportLabel("≫", "Next"), () => player.next()),
            ], wide ? "  " : " ");

            const showModes = inner >= 27;
            const repeatSuffix = state.repeatMode === "ONE" ? "1" : state.repeatMode === "ALL" ? "•" : "";
            const mode = (glyph: string, suffix: string, action: () => void) => {
              const content = showModes ? glyph + suffix : glyph;
              return chip(content, action, false, Boolean(suffix));
            };
            const adjustVolume = (delta: number) => () =>
              player.setVolume(Math.max(0, Math.min(100, volumePercent(player.getState().volume) + delta)));
            drawControls([
              mode("↻", repeatSuffix, () => player.toggleRepeat()),
              chip("-", adjustVolume(-5)),
              ...(showModes ? [{ plain: `${volumePercent(state.volume)}%`, styled: theme.fg("muted", `${volumePercent(state.volume)}%`) } as Item] : []),
              chip("+", adjustVolume(5)),
              mode("⇄", state.shuffle ? "•" : "", () => player.toggleShuffle()),
              mode("▣", state.isPip ? "•" : "", () => player.togglePip()),
            ], " ");
            if (inner >= 24) lines.push("");

            const queue: QueueTrack[] = Array.isArray(state.queue) ? state.queue : [];
            const currentIndex = queue.findIndex(track => track?.isCurrent);
            const next = queue[currentIndex + 1] ?? queue.find(track => !track?.isCurrent) ?? queue[0];
            if (next) {
              const nextLine = `↳ Next: ${clean(next.title)}`;
              const y = lines.length;
              lines.push(theme.fg("muted", clip(nextLine)));
              hitboxes.push({ x: 0, y, end: Math.min(inner, visibleWidth(nextLine)), action: () => player.next() });
              if (inner >= 24) lines.push("");
            }

            const queueHeading = `≡ Queue (${queue.length})`;
            const queueRule = Math.max(0, inner - visibleWidth(queueHeading) - 1);
            lines.push(`${theme.bold(theme.fg("muted", clip(queueHeading)))}${queueRule ? ` ${theme.fg("dim", "─".repeat(queueRule))}` : ""}`);
            if (!queue.length) {
              lines.push(theme.fg("muted", clip("Queue is empty")));
              return lines;
            }
            queueScrollOffset = Math.max(0, Math.min(queueScrollOffset, queue.length - 1));
            const maxOffset = Math.max(0, queue.length - MAX_QUEUE_ROWS);
            queueScrollOffset = Math.min(queueScrollOffset, maxOffset);
            const rows = queue.slice(queueScrollOffset, queueScrollOffset + MAX_QUEUE_ROWS);
            for (const [position, track] of rows.entries()) {
              const marker = track?.isCurrent ? "♫" : String(queueScrollOffset + position + 1).padStart(2, "0");
              const trackTitle = clean(track?.title) || "Unknown track";
              const trackArtist = clean(track?.artist);
              const left = `${marker} ${trackTitle}${trackArtist ? ` · ${trackArtist}` : ""}`;
              const right = clean(track?.duration);
              const gap = right ? 1 : 0;
              const leftWidth = Math.max(0, inner - visibleWidth(right) - gap);
              const styled = track?.isCurrent
                ? theme.bold(theme.fg("accent", truncateToWidth(left, leftWidth)))
                : `${theme.fg("muted", marker)} ${theme.fg("text", truncateToWidth(trackTitle + (trackArtist ? ` · ${trackArtist}` : ""), Math.max(0, leftWidth - visibleWidth(marker) - 1)))}`;
              const y = lines.length;
              lines.push(truncateToWidth(right
                ? `${styled}${" ".repeat(Math.max(gap, inner - visibleWidth(stripTerminalSequences(styled)) - visibleWidth(right)))}${theme.fg("muted", right)}`
                : styled, inner));
              const index = typeof track?.index === "number" ? track.index : queueScrollOffset + position;
              hitboxes.push({ x: 0, y, end: inner, action: () => player.playQueueIndex(index) });
            }
            const remaining = queue.length - queueScrollOffset - rows.length;
            if (queueScrollOffset > 0 || remaining > 0) {
              const position = queueScrollOffset > 0
                ? `↑ ${queueScrollOffset} above · ${remaining} more ↓`
                : `… ${remaining} more (scroll)`;
              lines.push(theme.fg("muted", clip(position)));
            }
            return lines;
          },
          handleMouse(event: Click) {
            if (event.type === "wheel") {
              const maxOffset = Math.max(0, (player.getState().queue ?? []).length - MAX_QUEUE_ROWS);
              if (maxOffset === 0) return;
              const direction = (event.wheelDelta ?? 1) > 0 ? 1 : -1;
              const next = Math.max(0, Math.min(maxOffset, queueScrollOffset + direction));
              if (next === queueScrollOffset) return;
              queueScrollOffset = next;
              requestRender();
              return { handled: true };
            }
            if (event.type !== "click" || event.button !== "left") return;
            const button = hitboxes.find(hit => hit.y === event.y && event.x >= hit.x && event.x < hit.end);
            if (!button) return;
            button.action();
            return { handled: true };
          },
        },
        dispose() {
          invalidate();
          unsubscribe();
        },
      };
    },
  };
}

// --- Shared panel registry -------------------------------------------------
// Since PR #31 Gentle Shell keeps providers in a process-global store keyed by
// `gentle-pi.sidebar-panel-providers/global/v1`, so any extension facade can
// register. Validation mirrors Shell's: keep both sides in sync.
const REGISTRY_KEY = Symbol.for("gentle-pi.sidebar-panel-providers/global/v1");
const PANEL_ID_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/;

type SharedRegistry = {
  providers: Map<string, { id: string; label: string; create: (context: { requestRender: () => void }) => unknown }>;
  listeners: Set<() => void>;
};

function sharedRegistry(): SharedRegistry {
  const shared = globalThis as typeof globalThis & { [REGISTRY_KEY]?: SharedRegistry };
  return shared[REGISTRY_KEY] ??= { providers: new Map(), listeners: new Set() };
}

export function registerYouTubePanelProvider(provider: { id: string; label: string; create: (context: { requestRender: () => void }) => unknown }): () => void {
  if (
    typeof provider?.id !== "string" || !PANEL_ID_PATTERN.test(provider.id) || provider.id.length > 80 ||
    typeof provider?.label !== "string" || !provider.label.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(provider.label) ||
    typeof provider?.create !== "function"
  ) {
    throw new Error("Invalid sidebar panel provider.");
  }
  const registry = sharedRegistry();
  if (registry.providers.has(provider.id)) throw new Error(`Sidebar panel provider already registered: ${provider.id}`);
  registry.providers.set(provider.id, { ...provider });
  for (const listener of registry.listeners) listener();
  let registered = true;
  return () => {
    if (!registered) return;
    registered = false;
    registry.providers.delete(provider.id);
    for (const listener of registry.listeners) listener();
  };
}

/**
 * Optional Pi entrypoint. Registers `cinlodev.youtube-player` in the shared
 * registry while the tab is available and activates the player service.
 */
export default function activate(pi: PanelAPI): void {
  activatePlayer(pi);
  const player = YouTubePlayerService.getInstance();
  let unregister: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    if (!ctx?.hasUI || unregister) return;
    const theme = () => ctx.ui.theme;
    unregister = registerYouTubePanelProvider(createYouTubePanelProvider(player, theme));
  });
  pi.on("session_shutdown", () => {
    unregister?.();
    unregister = undefined;
  });
}
