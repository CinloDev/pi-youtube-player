import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import activatePlayer from "./index.js";
import { YouTubePlayerService } from "./player-service.js";
import type { IYouTubePlayerService } from "./types.js";

type Player = Pick<IYouTubePlayerService, "getState" | "on" | "previous" | "togglePlay" | "next">;
type Theme = { fg(role: "accent" | "dim" | "muted", text: string): string; bold(text: string): string };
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
type Click = { type: string; button: string; x: number; y: number };

function time(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export function createYouTubePanelProvider(player: Player, getTheme: () => Theme, tui: TuiText) {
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
            // Browser-provided titles are plain, single-line terminal text.
            const title = tui.stripTerminalSequences(state.title).replace(/\p{Cc}|\p{Zl}|\p{Zp}/gu, " ").trim();
            const lines = [theme.bold(tui.truncateToWidth(connected ? title || "Nothing playing" : "YouTube disconnected", width))];
            if (!connected) return lines;

            const duration = Number.isFinite(state.duration) ? Math.max(0, state.duration) : 0;
            const elapsed = Number.isFinite(state.currentTime) ? Math.max(0, state.currentTime) : 0;
            const times = `${time(elapsed)} / ${duration ? time(duration) : "–"}`;
            const barWidth = Math.min(20, width - tui.visibleWidth(times) - 1);
            if (barWidth > 0) {
              const filled = duration > 0 ? Math.round(Math.min(1, elapsed / duration) * barWidth) : 0;
              lines.push(`${theme.fg("accent", "━".repeat(filled))}${theme.fg("dim", "─".repeat(barWidth - filled))} ${theme.fg("muted", times)}`);
            } else {
              lines.push(theme.fg("muted", tui.truncateToWidth(times, width)));
            }

            const playing = state.status === "playing";
            const buttons = [
              { label: "[Prev]", compact: "[<]", action: () => player.previous() },
              { label: playing ? "[Pause]" : "[Play]", compact: playing ? "[Ⅱ]" : "[▶]", action: () => player.togglePlay() },
              { label: "[Next]", compact: "[>]", action: () => player.next() },
            ];
            const full = buttons.map(button => button.label).join(" ");
            const labels = buttons.map(button => width >= full.length ? button.label : button.compact);
            const inline = tui.visibleWidth(labels.join(" ")) <= width;
            let row = "";
            for (const [index, label] of labels.entries()) {
              const text = tui.truncateToWidth(label, width);
              const x = row ? tui.visibleWidth(row) + 1 : 0;
              hitboxes.push({ x, y: lines.length, end: x + tui.visibleWidth(text), action: buttons[index].action });
              const colored = theme.fg("accent", text);
              if (inline) row += row ? ` ${colored}` : colored;
              else lines.push(colored);
            }
            if (row) lines.push(row);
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
