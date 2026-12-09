import activatePlayer from "./index.js";
import { YouTubePlayerService } from "./player-service.js";
import type { IYouTubePlayerService, QueueTrack } from "./types.js";

type Player = Pick<IYouTubePlayerService,
  "getState" | "on" | "previous" | "togglePlay" | "next" |
  "toggleRepeat" | "setVolume" | "toggleShuffle" | "togglePip" | "playQueueIndex"
>;
type Theme = {
  fg(role: string, text: string): string;
  bg(role: string, text: string): string;
  bold(text: string): string;
  style?(text: string, options: { fg?: unknown; bg?: unknown; bold?: boolean }): string;
  appearance?: string;
};
type SessionContext = { hasUI: boolean; ui: { theme: Theme } };
type PanelAPI = {
  on(event: "session_start" | "session_shutdown", listener: (event: unknown, ctx: SessionContext) => void | Promise<void>): void;
};
type Click = { type: string; button: string; x: number; y: number };

/**
 * CUTE-style role with graceful fallbacks: try each token in order and keep
 * the first the theme accepts, so unknown tokens never throw.
 */
function role(theme: Theme, ...names: [string, ...string[]]): (text: string) => string {
  for (const name of names) {
    try {
      theme.fg(name, "");
      return (text: string) => theme.fg(name, text);
    } catch {
      continue;
    }
  }
  return (text: string) => theme.fg("text", text);
}

// Fixed Sexy pink: this repo tracks the user's own setup, and Pi only hands
// us palette approximations of the theme accent. White text on top.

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

export function createYouTubePanelProvider(player: Player, getTheme: () => Theme) {
  return {
    id: "cinlodev.youtube-player",
    label: "YouTube Player",
    create({ requestRender }: { requestRender: () => void }) {
      let hitboxes: { x: number; y: number; end: number; action: () => void }[] = [];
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
            const lines: string[] = [];
            const pink = role(theme, "pinkBright", "accent");
            const mint = role(theme, "mint", "success");
            const gold = role(theme, "heading", "accent");
            const cyan = role(theme, "cyan", "accent");
            const yellow = role(theme, "warning", "accent");
            const playing = state.status === "playing";
            const statusText = playing ? "Playing" : "Paused";
            const brand = `♫ ${name}`;
            const statusGap = Math.max(1, inner - visibleWidth(brand) - visibleWidth(statusText));
            lines.push(truncateToWidth(`${theme.bold(pink(truncateToWidth(brand, Math.max(1, inner - visibleWidth(statusText) - 1))))}${" ".repeat(statusGap)}${playing ? pink(statusText) : theme.fg("muted", statusText)}`, Math.max(1, inner)));
            if (!connected) return [...lines, theme.fg("muted", clip("YouTube disconnected"))];

            // Violet Deck has no cover frame or section heading: title and artist first.
            lines.push(theme.bold(pink(clip(title || "Nothing playing"))));
            if (artist) lines.push(theme.fg("muted", clip(artist)));
            if (inner >= 24) lines.push("");

            const duration = Number.isFinite(state.duration) ? Math.max(0, state.duration) : 0;
            const elapsed = Number.isFinite(state.currentTime) ? Math.max(0, state.currentTime) : 0;
            const current = time(elapsed);
            const total = duration ? time(duration) : "–";
            const barWidth = inner - visibleWidth(current) - visibleWidth(total) - 2;
            if (barWidth >= 3) {
              const filled = duration > 0 ? Math.round(Math.min(1, elapsed / duration) * barWidth) : 0;
              const knob = filled > 0 && filled < barWidth ? theme.fg("text", "●") : "";
              const meter = `${pink("━".repeat(knob ? filled - 1 : filled))}${knob}${theme.fg("dim", "─".repeat(barWidth - filled))}`;
              lines.push(`${theme.fg("text", current)} ${meter} ${theme.fg("muted", total)}`);
            } else {
              const times = `${current} / ${total}`;
              lines.push(theme.fg("muted", clip(visibleWidth(times) <= inner ? times : current)));
            }
            if (inner >= 24) lines.push("");

            type Item = { plain: string; styled: string; action?: () => void };
            // Violet Deck fixed palette (see design/music-panel/03-violet-deck.html):
            // tinted slab, light-pink play button with dark text. Without
            // style() this degrades to CUTE text with no background.
            const DECK_BG = { kind: "rgb", r: 46, g: 33, b: 58 };
            const PLAY_BG = { kind: "rgb", r: 243, g: 154, b: 198 };
            const PLAY_FG = { kind: "rgb", r: 28, g: 20, b: 26 };
            const canTint = typeof theme.style === "function";
            const deckBg = (text: string): string => (canTint ? theme.style!(text, { bg: DECK_BG }) : text);
            const currentBg = deckBg;
            const playBg = (text: string): string =>
              canTint ? theme.style!(text, { fg: PLAY_FG, bg: PLAY_BG }) : text;
            const chip = (content: string, action: () => void, paint: (text: string) => string): Item => {
              const plain = inner >= 3 ? ` ${content} ` : content;
              return { plain, styled: paint(plain), action };
            };
            const drawControls = (items: Item[], gap: string, decked = false) => {
              const gapWidth = visibleWidth(gap);
              let row: Item[] = [];
              let columns = 0;
              const tintWord = (text: string): string => (decked ? deckBg(text) : text);
              const flush = () => {
                if (!row.length) return;
                const x0 = Math.max(0, Math.floor((inner - columns) / 2));
                let x = x0;
                // Style the padding so the host never trims it apart from its hitbox.
                const pad = x0 ? tintWord(theme.fg("text", " ".repeat(x0))) : "";
                const body = row.map(item => {
                  const end = Math.min(inner, x + visibleWidth(item.plain.trimEnd()));
                  if (item.action) hitboxes.push({ x, y: lines.length, end, action: item.action });
                  x += visibleWidth(item.plain) + gapWidth;
                  return decked ? deckBg(item.styled) : item.styled;
                }).join(tintWord(gap));
                // A chip is never narrower than its glyph: trim the row, never the rail.
                // Decked rows are padded full-bleed so the slab has straight edges.
                const right = decked ? tintWord(" ".repeat(Math.max(0, inner - x0 - columns))) : "";
                lines.push(truncateToWidth(pad + body + right, inner));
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
            const playLabel = wide ? `${playing ? "‖" : "▶"} ${playing ? "Pause" : "Play"}` : playing ? "‖" : "▶";
            const playPlain = inner >= 3 ? ` ${playLabel} ` : playLabel;
            const playItem: Item = { plain: playPlain, styled: theme.bold(pink(playPlain)), action: () => player.togglePlay() };
            if (canTint) playItem.styled = theme.bold(playBg(playPlain));
            drawControls([
              chip(wide ? "← Prev" : "←", () => player.previous(), cyan),
              playItem,
              chip(wide ? "Next ›" : "›", () => player.next(), cyan),
            ], wide ? "  " : " ", true);

            const showModes = inner >= 27;
            const repeatSuffix = state.repeatMode === "ONE" ? "1" : state.repeatMode === "ALL" ? "\u2022" : "";
            const repeatPaint = state.repeatMode === "ONE"
              ? (text: string) => theme.bold(pink(text))
              : state.repeatMode === "ALL" ? (text: string) => theme.bold(mint(text)) : (text: string) => theme.fg("dim", text);
            const mode = (glyph: string, suffix: string, action: () => void, lit: (text: string) => string) => {
              const content = showModes ? glyph + suffix : glyph;
              return chip(content, action, suffix ? lit : (text: string) => theme.fg("dim", text));
            };
            const adjustVolume = (delta: number) => () =>
              player.setVolume(Math.max(0, Math.min(100, volumePercent(player.getState().volume) + delta)));
            const volPct = `${volumePercent(state.volume)}%`.padStart(4);
            const volItem: Item = { plain: volPct, styled: theme.fg("muted", volPct) };
            const volWord: Item = { plain: "Vol", styled: theme.fg("muted", "Vol") };
            const glyphRow: Item[] = [
              mode("\u21bb", repeatSuffix, () => player.toggleRepeat(), repeatPaint),
              chip("-", adjustVolume(-5), yellow),
              ...(showModes ? [volItem] : []),
              chip("+", adjustVolume(5), mint),
              mode("\u21c4", state.shuffle ? "\u2022" : "", () => player.toggleShuffle(), (text: string) => theme.bold(mint(text))),
              mode("\u25a3", state.isPip ? "\u2022" : "", () => player.togglePip(), pink),
            ];
            const labeledRow: Item[] | null = showModes ? [
              chip(`Repeat${repeatSuffix ? ` ${repeatSuffix}` : ""}`, () => player.toggleRepeat(), repeatSuffix ? repeatPaint : (text: string) => theme.fg("dim", text)),
              volWord,
              chip("-", adjustVolume(-5), yellow),
              volItem,
              chip("+", adjustVolume(5), mint),
              chip("Shuffle", () => player.toggleShuffle(), state.shuffle ? (text: string) => theme.bold(mint(text)) : (text: string) => theme.fg("dim", text)),
              chip("PiP", () => player.togglePip(), state.isPip ? pink : (text: string) => theme.fg("dim", text)),
            ] : null;
            const rowFits = (items: Item[], gap: string): boolean =>
              items.reduce((n, item, i) => n + (i > 0 ? visibleWidth(gap) : 0) + visibleWidth(item.plain), 0) <= inner;
            const useLabels = labeledRow !== null && rowFits(labeledRow, " ");
            drawControls(useLabels && labeledRow ? labeledRow : glyphRow, " ", true);
            if (inner >= 24) lines.push("");

            const queue: QueueTrack[] = Array.isArray(state.queue) ? state.queue : [];
            const currentIndex = queue.findIndex(track => track?.isCurrent);
            const next = queue[currentIndex + 1] ?? queue.find(track => !track?.isCurrent) ?? queue[0];
            if (next) {
              const nextTitle = clean(next.title);
              const y = lines.length;
              const styledNext = `${theme.fg("dim", "↳ Next: ")}${cyan(truncateToWidth(nextTitle, Math.max(0, inner - visibleWidth("↳ Next: "))))}`;
              lines.push(clip(styledNext));
              hitboxes.push({ x: 0, y, end: Math.min(inner, visibleWidth(`↳ Next: ${nextTitle}`)), action: () => player.next() });
              if (inner >= 24) lines.push("");
            }

            const queueTitle = `Queue / ${queue.length}`;
            const queueGap = Math.max(1, inner - visibleWidth(queueTitle) - visibleWidth("Time"));
            lines.push(truncateToWidth(`${theme.fg("muted", queueTitle)}${" ".repeat(queueGap)}${theme.fg("dim", "Time")}`, Math.max(1, inner)));
            lines.push(`${theme.fg("dim", "\u2500".repeat(Math.max(0, inner)))}`);
            if (!queue.length) {
              lines.push(theme.fg("muted", clip("Queue is empty")));
              return lines;
            }
            for (const [position, track] of queue.entries()) {
              const marker = track?.isCurrent ? "\u25b8" : String(position + 1).padStart(2, "0");
              const trackTitle = clean(track?.title) || "Unknown track";
              const trackArtist = clean(track?.artist);
              const left = `${marker} ${trackTitle}${trackArtist ? ` · ${trackArtist}` : ""}`;
              const right = clean(track?.duration);
              const gap = right ? 1 : 0;
              const leftWidth = Math.max(0, inner - visibleWidth(right) - gap);
              const styled = track?.isCurrent
                ? theme.bold(pink(truncateToWidth(left, leftWidth)))
                : `${gold(marker)} ${theme.fg("text", truncateToWidth(trackTitle, Math.max(0, leftWidth - visibleWidth(marker) - 1 - (trackArtist ? visibleWidth(` · ${trackArtist}`) : 0))))}${trackArtist ? ` ${theme.fg("dim", "·")} ${cyan(truncateToWidth(trackArtist, Math.max(0, leftWidth - visibleWidth(marker) - 1 - visibleWidth(trackTitle) - 3)))}` : ""}`;
              const y = lines.length;
              let line = truncateToWidth(right
                ? `${styled}${" ".repeat(Math.max(gap, inner - visibleWidth(stripTerminalSequences(styled)) - visibleWidth(right)))}${theme.fg("muted", right)}`
                : styled, inner);
              if (track?.isCurrent && canTint) {
                line = currentBg(line + " ".repeat(Math.max(0, inner - visibleWidth(line))));
              }
              lines.push(line);
              const index = typeof track?.index === "number" ? track.index : position;
              hitboxes.push({ x: 0, y, end: inner, action: () => player.playQueueIndex(index) });
            }
            return lines;
          },
          handleMouse(event: Click) {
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
