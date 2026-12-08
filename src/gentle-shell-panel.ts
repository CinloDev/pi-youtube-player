import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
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
type TuiText = {
  truncateToWidth(text: string, width: number): string;
  visibleWidth(text: string): number;
  stripTerminalSequences(text: string): string;
};
type SessionContext = { hasUI: boolean; ui: { theme: Theme } };
type PanelAPI = {
  events: object;
  on(event: "session_start" | "session_shutdown", listener: (event: unknown, ctx: SessionContext) => void | Promise<void>): void;
};
type Click = { type: string; button: string; x: number; y: number; wheelDelta?: number };

function time(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

function volumePercent(volume: number): number {
  return Number.isFinite(volume) ? Math.max(0, Math.min(100, Math.round(volume > 1 ? volume : volume * 100))) : 0;
}

function clean(tui: TuiText, text: unknown): string {
  return tui.stripTerminalSequences(typeof text === "string" ? text : "").replace(/\p{Cc}|\p{Zl}|\p{Zp}/gu, " ").trim();
}

const MAX_QUEUE_ROWS = 8;

export function createYouTubePanelProvider(player: Player, getTheme: () => Theme, tui: TuiText) {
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
            const clip = (text: string) => tui.truncateToWidth(text, inner);
            // Browser-provided metadata is plain, single-line terminal text.
            const title = clean(tui, state.title);
            const artist = clean(tui, state.artist);
            const name = state.platform === "music" ? "YouTube Music" : "YouTube";
            const lines = [theme.bold(theme.fg("accent", clip(`♫ ${name}`)))];
            if (!connected) return [...lines, theme.fg("muted", clip("YouTube disconnected"))];

            const heading = "♪ Now playing";
            const rule = Math.max(0, inner - tui.visibleWidth(heading) - 1);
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
              lines.push(`${box[0]}  ${theme.bold(theme.fg("accent", tui.truncateToWidth(titleLine, textWidth)))}`);
              lines.push(`${box[1]}  ${theme.fg("muted", tui.truncateToWidth(artist, textWidth))}`);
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
            const barWidth = inner - tui.visibleWidth(current) - tui.visibleWidth(total) - 2;
            if (barWidth >= 3) {
              const filled = duration > 0 ? Math.round(Math.min(1, elapsed / duration) * barWidth) : 0;
              const meter = `${theme.fg("accent", "━".repeat(filled))}${theme.fg("dim", "─".repeat(barWidth - filled))}`;
              lines.push(`${theme.fg("text", current)} ${meter} ${theme.fg("muted", total)}`);
            } else {
              const times = `${current} / ${total}`;
              lines.push(theme.fg("muted", clip(tui.visibleWidth(times) <= inner ? times : current)));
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
              const gapWidth = tui.visibleWidth(gap);
              let row: Item[] = [];
              let columns = 0;
              const flush = () => {
                if (!row.length) return;
                let x = Math.max(0, Math.floor((inner - columns) / 2));
                // Style the padding so the host never trims it apart from its hitbox.
                const pad = x ? theme.fg("text", " ".repeat(x)) : "";
                const body = row.map(item => {
                  const end = Math.min(inner, x + tui.visibleWidth(item.plain.trimEnd()));
                  if (item.action) hitboxes.push({ x, y: lines.length, end, action: item.action });
                  x += tui.visibleWidth(item.plain) + gapWidth;
                  return item.styled;
                }).join(gap);
                // A chip is never narrower than its glyph: trim the row, never the rail.
                lines.push(tui.truncateToWidth(pad + body, inner));
                row = [];
                columns = 0;
              };
              for (const item of items) {
                const size = tui.visibleWidth(item.plain);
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
              const nextLine = `↳ Next: ${clean(tui, next.title)}`;
              const y = lines.length;
              lines.push(theme.fg("muted", clip(nextLine)));
              hitboxes.push({ x: 0, y, end: Math.min(inner, tui.visibleWidth(nextLine)), action: () => player.next() });
              if (inner >= 24) lines.push("");
            }

            const queueHeading = `≡ Queue (${queue.length})`;
            const queueRule = Math.max(0, inner - tui.visibleWidth(queueHeading) - 1);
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
              const trackTitle = clean(tui, track?.title) || "Unknown track";
              const trackArtist = clean(tui, track?.artist);
              const left = `${marker} ${trackTitle}${trackArtist ? ` · ${trackArtist}` : ""}`;
              const right = clean(tui, track?.duration);
              const gap = right ? 1 : 0;
              const leftWidth = Math.max(0, inner - tui.visibleWidth(right) - gap);
              const styled = track?.isCurrent
                ? theme.bold(theme.fg("accent", tui.truncateToWidth(left, leftWidth)))
                : `${theme.fg("muted", marker)} ${theme.fg("text", tui.truncateToWidth(trackTitle + (trackArtist ? ` · ${trackArtist}` : ""), Math.max(0, leftWidth - tui.visibleWidth(marker) - 1)))}`;
              const y = lines.length;
              lines.push(tui.truncateToWidth(right
                ? `${styled}${" ".repeat(Math.max(gap, inner - tui.visibleWidth(tui.stripTerminalSequences(styled)) - tui.visibleWidth(right)))}${theme.fg("muted", right)}`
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

/** Optional Pi entrypoint. Load this instead of loading the two extensions separately. */
export default async function activateWithGentleShell(pi: PanelAPI): Promise<void> {
  const root = process.env.PI_YOUTUBE_GENTLE_SHELL;
  if (!root) throw new Error("Set PI_YOUTUBE_GENTLE_SHELL to the Gentle Shell checkout or package directory.");
  const entryPath = resolve(root, "extensions/gentle-shell.ts");
  const registryPath = resolve(root, "lib/sidebar-panel-providers.ts");
  const tuiPath = createRequire(registryPath).resolve("@earendil-works/pi-tui");
  const [shell, registry, tui] = await Promise.all([entryPath, registryPath, tuiPath].map(path => import(pathToFileURL(path).href)));

  activatePlayer(pi);
  const player = YouTubePlayerService.getInstance();
  let unregister: (() => void) | undefined;
  // Pi gives independently loaded extensions different events facades. Both
  // factories must use this exact facade for Shell's per-events registry.
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI || unregister) return;
    unregister = registry.registerSidebarPanelProvider(pi.events, createYouTubePanelProvider(player, () => ctx.ui.theme, tui));
  });
  shell.default(pi);
  pi.on("session_shutdown", () => {
    unregister?.();
    unregister = undefined;
  });
}
