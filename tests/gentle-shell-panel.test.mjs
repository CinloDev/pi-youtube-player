import assert from "node:assert/strict";
import test, { mock } from "node:test";
import activate, { YouTubePlayerClient, YouTubePlayerService, YOUTUBE_PLAYER_SYMBOL } from "../dist/index.js";

function player() {
  const state = {
    title: "A track", artist: "An artist", platform: "music", status: "playing",
    currentTime: 30, duration: 120, connectedClients: 1, volume: 0.6,
    repeatMode: "NONE", shuffle: false, isPip: false,
    queue: [
      { index: 0, title: "A track", artist: "An artist", duration: "2:00", isCurrent: true },
      { index: 1, title: "B track", artist: "Another artist", duration: "3:10" },
    ],
  };
  const listeners = new Set();
  return {
    state,
    listeners,
    getState: () => ({ ...state, queue: state.queue.map(track => ({ ...track })) }),
    on(event, listener) {
      assert.equal(event, "stateChange");
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    previous: mock.fn(),
    togglePlay: mock.fn(),
    next: mock.fn(),
    toggleRepeat: mock.fn(),
    toggleShuffle: mock.fn(),
    togglePip: mock.fn(),
    setVolume: mock.fn(),
    playQueueIndex: mock.fn(),
    update(update) {
      Object.assign(state, update);
      for (const listener of listeners) listener(state);
    },
  };
}

const plainTheme = { fg: (_role, text) => text, bg: (_role, text) => text, bold: text => text };
const { createYouTubePanelProvider, visibleWidth, stripTerminalSequences, truncateToWidth } =
  await import("../dist/gentle-shell-panel.js");
const panelProvider = async (service, theme = plainTheme) =>
  createYouTubePanelProvider(service, () => theme);

function click(rail, width, token, button = "left") {
  const lines = rail.render(width);
  const y = lines.findIndex(line => line.includes(token));
  assert.notEqual(y, -1, `No ${token} in ${lines.join("\n")}`);
  return rail.handleMouse({ type: "click", button, x: lines[y].indexOf(token), y });
}

test("publishes the YouTube Player provider and renders the full card within width", async () => {
  const service = player();
  const provider = await panelProvider(service);
  assert.equal(provider.id, "cinlodev.youtube-player");
  assert.equal(provider.label, "YouTube Player");
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    const joined = rail.render(44).join("\n");
    assert.match(joined, /YouTube Music/);
    assert.match(joined, /Playing/);
    assert.match(joined, /A track/);
    assert.match(joined, /An artist/);
    assert.match(joined, /00:30.*02:00/s);
    assert.match(joined, /[━]+●?[─]*/);
    assert.match(joined, /Next: B track/);
    assert.match(joined, /Queue \/ 2/);
    assert.match(joined, /Time/);
    assert.doesNotMatch(joined, /Now playing/);
    assert.doesNotMatch(joined, /┌/);
    service.update({ platform: "youtube" });
    assert.match(rail.render(44)[0], /YouTube\s+Playing/);
    service.update({ platform: "music", title: "\x1b[31mA very long\ntrack\x1b[0m" });
    for (const width of [0, 1, 5, 12, 23, 32, 44]) {
      const lines = rail.render(width);
      assert.ok(lines.every(line => visibleWidth(line) <= width && !/[\x1b\n]/.test(line)));
    }
    service.update({ title: "漢字テストの長いタイトルです", artist: "ケツメイシ" });
    for (const width of [12, 23, 32, 44]) {
      const lines = rail.render(width);
      assert.ok(lines.every(line => visibleWidth(line) <= width));
    }
  } finally {
    dispose();
  }
});

test("the transport chips invoke the existing service, once per left click", async () => {
  const service = player();
  const provider = await panelProvider(service);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    assert.equal(click(rail, 44, "Prev")?.handled, true);
    assert.equal(click(rail, 44, "Pause", "right"), undefined);
    assert.equal(click(rail, 44, "Pause")?.handled, true);
    assert.equal(click(rail, 44, "Next")?.handled, true);
    assert.deepEqual([service.previous, service.togglePlay, service.next].map(fn => fn.mock.callCount()), [1, 1, 1]);
    service.update({ status: "paused" });
    assert.match(rail.render(44).join("\n"), /\bPlay\b/);
  } finally {
    dispose();
  }
});

test("violet deck: transport and volume share one tinted slab", async () => {
  const service = player();
  const style = mock.fn((text, _options) => text);
  const theme = { ...plainTheme, style, colors: { accent: { kind: "rgb", r: 244, g: 56, b: 136 } }, appearance: "dark" };
  const provider = await panelProvider(service, theme);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    const lines = rail.render(64);
    const y = lines.findIndex(line => line.includes("Pause"));
    assert.match(lines[y].trim(), /^← Prev +‖ Pause +Next ›$/);
    assert.ok(lines[y].indexOf("←") > 0);
    assert.match(lines[y + 1], /Vol/);
    assert.match(lines[y + 1], /60%/);
    assert.match(lines[y + 1], /Shuffle/);
    assert.match(lines[y + 1], /Repeat/);
    assert.match(lines[y + 1], /PiP/);
    const bgs = style.mock.calls.map(call => call.arguments[1]?.bg);
    assert.ok(bgs.length > 0);
    assert.ok(bgs.every(bg => bg && bg.kind === "rgb"));
    assert.ok(new Set(bgs.map(bg => `${bg.r},${bg.g},${bg.b}`)).size >= 2, "deck and play chips differ");
    service.update({ status: "paused" });
    const relaid = rail.render(44);
    const moved = relaid.findIndex(line => line.includes("Play"));
    assert.match(relaid[moved].trim(), /^← Prev +▶ Play +Next ›$/);
  } finally {
    dispose();
  }
});

const coreRoles = ["accent", "dim", "muted", "text", "success", "error", "warning", "border", "selectedBg"];
const strictFg = () => mock.fn((role, text) => {
  if (!coreRoles.includes(role)) throw new Error(`Unknown theme color: ${role}`);
  return text;
});
const strictBg = () => mock.fn((role, text) => {
  if (!coreRoles.includes(role)) throw new Error(`Unknown theme color: ${role}`);
  return text;
});

test("controls prefer the CUTE roles and fall back without throwing", async () => {
  const service = player();
  const fg = mock.fn((_role, text) => text);
  const bg = mock.fn((_role, text) => text);
  const provider = await panelProvider(service, { ...plainTheme, fg, bg });
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    rail.render(44);
    assert.equal(bg.mock.calls.length, 0, "no theme.bg dependency; style() paints the chips");
    for (const [role, token] of [["cyan", "← Prev"], ["pinkBright", "‖ Pause"], ["cyan", "Next ›"]]) {
      assert.ok(fg.mock.calls.some(call => call.arguments[0] === role && call.arguments[1].includes(token)), `${role} ${token}`);
    }
    service.update({ repeatMode: "ONE", shuffle: true, isPip: true });
    rail.render(44);
    for (const [role, token] of [["pinkBright", "↻1"], ["mint", "⇄•"], ["pinkBright", "▣•"], ["warning", "-"], ["mint", "+"]]) {
      assert.ok(fg.mock.calls.some(call => call.arguments[0] === role && String(call.arguments[1]).includes(token)), `${role} ${token}`);
    }
    const strict = await panelProvider(service, { ...plainTheme, fg: strictFg(), bg: strictBg() });
    const mounted = strict.create({ requestRender() {} });
    try {
      mounted.rail.render(44);
      mounted.rail.handleMouse({ type: "wheel", button: "none", x: 0, y: 0, wheelDelta: 1 });
      mounted.rail.render(20);
    } finally {
      mounted.dispose();
    }
    assert.ok(fg.mock.calls.some(call => call.arguments[0] === "accent" && call.arguments[1].includes("← Prev")) === false,
      "permissive theme keeps the preferred roles");
  } finally {
    dispose();
  }
});

test("queue paints current gold and artists pink like CUTE", async () => {
  const service = player();
  const fg = mock.fn((_role, text) => text);
  const provider = await panelProvider(service, { ...plainTheme, fg });
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    const joined = rail.render(44).join("\n");
    assert.match(joined, /Next: B track/);
    assert.match(joined, /Queue \/ 2/);
    assert.match(joined, /Time/);
    assert.ok(fg.mock.calls.some(call => call.arguments[0] === "pinkBright" && /A track/.test(call.arguments[1])));
    assert.ok(fg.mock.calls.some(call => call.arguments[0] === "cyan" && /Another artist/.test(call.arguments[1])));
    assert.ok(fg.mock.calls.some(call => call.arguments[0] === "cyan" && /B track/.test(call.arguments[1])));
    assert.ok(fg.mock.calls.some(call => call.arguments[0] === "pinkBright" && /━/.test(call.arguments[1])));
    const strict = await panelProvider(service, { ...plainTheme, fg: strictFg() });
    const mounted = strict.create({ requestRender() {} });
    try {
      assert.match(mounted.rail.render(44).join("\n"), /Queue \/ 2/);
    } finally {
      mounted.dispose();
    }
  } finally {
    dispose();
  }
});

test("Violet Deck uses a fixed violet slab and a light pink playback chip", async () => {
  const service = player();
  const style = mock.fn((text, _options) => text);
  const theme = { ...plainTheme, style };
  const provider = await panelProvider(service, theme);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    rail.render(44);
    const calls = style.mock.calls.map(call => call.arguments);
    const deck = { kind: "rgb", r: 46, g: 33, b: 58 };
    const playChip = calls.filter(([text, options]) => text.includes("‖ Pause") && options.fg);
    assert.deepEqual(playChip, [[" ‖ Pause ", {
      fg: { kind: "rgb", r: 28, g: 20, b: 26 },
      bg: { kind: "rgb", r: 243, g: 154, b: 198 },
    }]]);
    for (const token of ["← Prev", "Next ›", "Repeat", "Shuffle", "PiP"]) {
      const tint = calls.find(([text, options]) => text.includes(token) && !options.fg);
      assert.deepEqual(tint?.[1], { bg: deck }, `${token} uses the slab background`);
    }
  } finally {
    dispose();
  }
});

test("extra controls delegate to the player and reflect its active modes", async () => {
  const service = player();
  const provider = await panelProvider(service);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    for (const token of ["Repeat", "-", "+", "Shuffle", "PiP"]) {
      assert.equal(click(rail, 44, token)?.handled, true);
    }
    assert.deepEqual(service.setVolume.mock.calls.map(call => call.arguments), [[55], [65]]);
    assert.deepEqual([service.toggleRepeat, service.toggleShuffle, service.togglePip].map(fn => fn.mock.callCount()), [1, 1, 1]);
    service.update({ repeatMode: "ONE", shuffle: true, isPip: true, volume: 0.03 });
    assert.match(rail.render(52).join("\n"), /Repeat 1.*-.*  3%.*\+.*Shuffle.*PiP/);
    assert.match(rail.render(44).join("\n"), /↻1.*-.*  3%.*\+.*⇄•.*▣•/);
    service.update({ volume: 0.05 });
    assert.match(rail.render(44).join("\n"), /  5% /);
    assert.equal(click(rail, 8, "-")?.handled, true);
    assert.deepEqual(service.setVolume.mock.calls[2].arguments, [0]);
    service.update({ volume: 0.98 });
    assert.equal(click(rail, 8, "+")?.handled, true);
    assert.deepEqual(service.setVolume.mock.calls[3].arguments, [100]);
  } finally {
    dispose();
  }
});

test("queue rows jump to the track and the next line advances playback", async () => {
  const service = player();
  const provider = await panelProvider(service);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    assert.equal(click(rail, 44, "Another artist")?.handled, true);
    assert.deepEqual(service.playQueueIndex.mock.calls.map(call => call.arguments), [[1]]);
    assert.equal(click(rail, 44, "Next: B track")?.handled, true);
    assert.equal(service.next.mock.callCount(), 1);
  } finally {
    dispose();
  }
});

test("no artwork frame: title and artist render directly", async () => {
  const service = player();
  const provider = await panelProvider(service);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    service.update({ thumbnailUrl: "https://example.test/cover.jpg" });
    const joined = rail.render(44).join("\n");
    assert.doesNotMatch(joined, /[┌┐└┘│]/);
    assert.match(joined, /A track/);
    assert.match(joined, /An artist/);
  } finally {
    dispose();
  }
});

test("narrow layouts keep every control distinct and clickable", async () => {
  const service = player();
  const provider = await panelProvider(service);
  const { rail, dispose } = provider.create({ requestRender() {} });
  try {
    service.update({ queue: [] });
    for (const width of [1, 8, 12, 20, 28]) {
      for (const token of ["←", "‖", "›"]) {
        assert.equal(click(rail, width, token)?.handled, true);
      }
      assert.ok(rail.render(width).every(line => visibleWidth(line) <= width));
    }
    assert.deepEqual([service.previous, service.togglePlay, service.next].map(fn => fn.mock.callCount()), [5, 5, 5]);
  } finally {
    dispose();
  }
});

test("the full queue renders in order without consuming wheel events", async () => {
  const service = player();
  const queue = Array.from({ length: 15 }, (_, index) => ({
    index, title: `Track ${index + 1}`, artist: "An artist", duration: "3:00", isCurrent: index === 0,
  }));
  service.update({ queue });
  const requestRender = mock.fn();
  const provider = await panelProvider(service);
  const { rail, dispose } = provider.create({ requestRender });
  try {
    const lines = rail.render(44);
    const start = lines.findIndex(line => line.startsWith("Queue / 15"));
    assert.ok(start >= 0, "queue header shows the full count");
    const rows = lines.slice(start + 2);
    assert.equal(rows.length, queue.length, "one row per track and no scroll footer");
    assert.deepEqual(rows.map(row => row.match(/Track \d+/)?.[0]), queue.map(track => track.title));
    for (const wheelDelta of [1, -1]) {
      assert.equal(rail.handleMouse({ type: "wheel", button: "none", x: 2, y: start + 2, wheelDelta }), undefined);
    }
    assert.equal(requestRender.mock.callCount(), 0);
    assert.deepEqual(rail.render(44), lines);
    assert.deepEqual([service.previous, service.togglePlay, service.next, service.playQueueIndex].map(fn => fn.mock.callCount()), [0, 0, 0, 0]);
    assert.equal(click(rail, 44, "Track 15")?.handled, true);
    assert.deepEqual(service.playQueueIndex.mock.calls.map(call => call.arguments), [[14]]);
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
  assert.match(mounted.rail.render(44).join("\n"), /00:45/);
  mounted.dispose();
  assert.equal(service.listeners.size, 0);
  service.update({ currentTime: 46 });
  assert.equal(requestRender.mock.callCount(), 1);
  assert.equal(service.getState().status, "playing");
  assert.deepEqual([service.previous, service.togglePlay, service.next].map(fn => fn.mock.callCount()), [0, 0, 0]);
  const reopened = provider.create({ requestRender });
  assert.equal(service.listeners.size, 1);
  assert.match(reopened.rail.render(44).join("\n"), /00:46/);
  reopened.dispose();
});

test("terminal text utils strip ANSI, measure wide chars and never overflow", () => {
  assert.equal(stripTerminalSequences("\x1b[1m\x1b[38;5;204mAB\x1b[0m"), "AB");
  assert.equal(visibleWidth("ABC"), 3);
  assert.equal(visibleWidth("漢字"), 4);
  assert.equal(visibleWidth("A\x1b[31m漢\x1b[0m"), 3);
  assert.equal(truncateToWidth("Hello world", 8), "Hello...");
  assert.equal(truncateToWidth("Hello world", 11), "Hello world");
  assert.equal(truncateToWidth("漢字テスト", 5), "漢...");
  assert.equal(truncateToWidth("漢字テストタイトル", 10), "漢字テ...");
  assert.ok(visibleWidth(truncateToWidth("漢字テストタイトル", 10)) <= 10);
  assert.equal(truncateToWidth("\x1b[1mHello world\x1b[0m", 8), "\x1b[1mHello...\x1b[0m");
  assert.ok(visibleWidth(truncateToWidth("\x1b[1mHello world\x1b[0m", 8)) <= 8);
});

test("the entrypoint publishes the provider in the shared registry and removes it on shutdown", async (t) => {
  t.mock.method(YouTubePlayerClient.prototype, "connect", () => {});
  const { default: activatePanel } = await import("../dist/gentle-shell-panel.js");
  const handlers = {};
  activatePanel({ on: (event, handler) => { handlers[event] = handler; } });
  const key = Symbol.for("gentle-pi.sidebar-panel-providers/global/v1");
  const registry = () => globalThis[key];
  try {
    handlers.session_start(null, { hasUI: false, ui: { theme: plainTheme } });
    assert.equal(registry()?.providers?.has("cinlodev.youtube-player") ?? false, false);
    handlers.session_start(null, { hasUI: true, ui: { theme: plainTheme } });
    const provider = registry()?.providers?.get("cinlodev.youtube-player");
    assert.equal(provider?.label, "YouTube Player");
    const mounted = provider.create({ requestRender() {} });
    assert.match(mounted.rail.render(44).join("\n"), /♫ YouTube/);
    mounted.dispose();
  } finally {
    handlers.session_shutdown();
  }
  assert.equal(registry()?.providers?.has("cinlodev.youtube-player") ?? false, false);
});

test("plain Pi keeps /yt and the singleton exposed to CUTE", async (t) => {
  t.mock.method(YouTubePlayerClient.prototype, "connect", () => {});
  const service = YouTubePlayerService.getInstance();
  service.updateState({ title: "A track", artist: "An artist", status: "playing", connectedClients: 1 });
  const commands = new Map();
  const api = { registerCommand: (name, command) => commands.set(name, command) };
  const connections = YouTubePlayerClient.prototype.connect.mock.callCount();
  activate(api);
  // Loading both entrypoints (settings discovery plus an explicit -e flag)
  // must not open a second client nor register /yt twice.
  activate(api);
  assert.equal(YouTubePlayerClient.prototype.connect.mock.callCount(), connections);
  assert.equal(commands.size, 1);
  assert.equal(globalThis[YOUTUBE_PLAYER_SYMBOL], service);
  const notify = mock.fn();
  const message = "▶ An artist - A track (00:00/00:00) [Vol: 100%]";
  assert.equal(await commands.get("yt").handler("status", { ui: { notify } }), message);
  assert.deepEqual(notify.mock.calls.map(call => call.arguments), [[message, "info"]]);
});
