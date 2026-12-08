import assert from "node:assert/strict";
import test, { mock } from "node:test";
import activate, { YouTubePlayerClient, YouTubePlayerService, YOUTUBE_PLAYER_SYMBOL } from "../dist/index.js";

function player() {
  const state = { title: "A track", status: "playing", currentTime: 30, duration: 120, connectedClients: 1 };
  const listeners = new Set();
  return {
    state,
    listeners,
    getState: () => ({ ...state }),
    on(event, listener) {
      assert.equal(event, "stateChange");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    previous: mock.fn(),
    togglePlay: mock.fn(),
    next: mock.fn(),
    update(update) {
      Object.assign(state, update);
      for (const listener of listeners) listener(state);
    },
  };
}

const panelProvider = async (service) => {
  const { createYouTubePanelProvider } = await import("../dist/gentle-shell-panel.js");
  return createYouTubePanelProvider(service, () => ({ fg: (_role, text) => text, bold: text => text }), {
    truncateToWidth: (text, width) => Array.from(text).slice(0, width).join(""),
    visibleWidth: text => Array.from(text).length,
    stripTerminalSequences: text => text.replace(/\x1b\[[0-9;]*m/g, ""),
  });
};

function click(rail, width, token, button = "left") {
  const lines = rail.render(width);
  const y = lines.findIndex(line => line.includes(token));
  assert.notEqual(y, -1, `No ${token} in ${lines.join("\n")}`);
  return rail.handleMouse({ type: "click", button, x: lines[y].indexOf(token), y });
}

test("publishes the YouTube Player provider and renders title and progress within width", async () => {
  const service = player();
  const provider = await panelProvider(service);
  assert.equal(provider.id, "cinlodev.youtube-player");
  assert.equal(provider.label, "YouTube Player");
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    const lines = rail.render(32);
    assert.match(lines.join("\n"), /A track\n.*0:30.*2:00/s);
    assert.match(lines.join("\n"), /[━]+[─]+/);
    service.update({ title: "\x1b[31mA very long\ntrack\x1b[0m" });
    for (const width of [0, 1, 5, 12, 23, 32]) {
      const lines = rail.render(width);
      assert.ok(lines.every(line => Array.from(line).length <= width && !/[\x1b\n]/.test(line)));
    }
  } finally {
    dispose();
  }
});

test("the three visible controls invoke the existing service, once per left click", async () => {
  const service = player();
  const provider = await panelProvider(service);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    assert.equal(click(rail, 32, "Prev")?.handled, true);
    assert.equal(click(rail, 32, "Pause", "right"), undefined);
    assert.equal(click(rail, 32, "Pause")?.handled, true);
    assert.equal(click(rail, 32, "Next")?.handled, true);
    assert.deepEqual([service.previous, service.togglePlay, service.next].map(fn => fn.mock.callCount()), [1, 1, 1]);
    service.update({ status: "paused" });
    assert.match(rail.render(32).join("\n"), /\bPlay\b/);
  } finally {
    dispose();
  }
});

test("activation subscribes, changes repaint, hiding detaches without a playback action", async () => {
  const service = player();
  const provider = await panelProvider(service);
  const requestRender = mock.fn();
  assert.equal(service.listeners.size, 0);
  const mounted = provider.create({ requestRender });
  assert.equal(service.listeners.size, 1);
  service.update({ currentTime: 45 });
  assert.equal(requestRender.mock.callCount(), 1);
  assert.match(mounted.rail.render(32).join("\n"), /0:45/);
  mounted.dispose();
  assert.equal(service.listeners.size, 0);
  service.update({ currentTime: 46 });
  assert.equal(requestRender.mock.callCount(), 1);
  assert.equal(service.getState().status, "playing");
  assert.deepEqual([service.previous, service.togglePlay, service.next].map(fn => fn.mock.callCount()), [0, 0, 0]);
  const reopened = provider.create({ requestRender });
  assert.equal(service.listeners.size, 1);
  assert.match(reopened.rail.render(32).join("\n"), /0:46/);
  reopened.dispose();
});

test("plain Pi keeps /yt and the singleton exposed to CUTE", async (t) => {
  t.mock.method(YouTubePlayerClient.prototype, "connect", () => {});
  const service = YouTubePlayerService.getInstance();
  service.updateState({ title: "A track", artist: "An artist", status: "playing", connectedClients: 1 });
  const commands = new Map();
  activate({ registerCommand: (name, command) => commands.set(name, command) });
  assert.equal(YouTubePlayerClient.prototype.connect.mock.callCount(), 1);
  assert.equal(globalThis[YOUTUBE_PLAYER_SYMBOL], service);
  const notify = mock.fn();
  const message = "▶ An artist - A track (00:00/00:00) [Vol: 100%]";
  assert.equal(await commands.get("yt").handler("status", { ui: { notify } }), message);
  assert.deepEqual(notify.mock.calls.map(call => call.arguments), [[message, "info"]]);
});
