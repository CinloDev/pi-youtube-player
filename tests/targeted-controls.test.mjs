import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const background = readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
const content = readFileSync(new URL('../extension/content-script.js', import.meta.url), 'utf8');

function browser() {
  const tabA = { id: 1, audible: true, active: false, url: 'https://music.youtube.com/watch?v=a' };
  const tabB = { id: 2, audible: false, active: true, url: 'https://www.youtube.com/watch?v=b' };
  const records = [], commands = [];
  let ws, receive, now = 10_000, deferred = false;
  const queries = [];
  class WebSocket {
    static OPEN = 1;
    readyState = 1;
    constructor() { ws = this; }
    send(serialized) { records.push(JSON.parse(serialized)); }
  }
  vm.runInNewContext(background, {
    WebSocket, Date: { now: () => now }, crypto: { randomUUID: () => 'fixture-session' },
    console: { log() {}, warn() {} }, setInterval() {}, setTimeout() {},
    chrome: {
      tabs: {
        query(_filters, callback) { if (deferred) queries.push(callback); else callback([tabA, tabB]); },
        sendMessage(...args) { commands.push(JSON.parse(JSON.stringify(args))); return Promise.resolve(); },
      },
      runtime: { onMessage: { addListener(fn) { receive = fn; } } },
    },
  });
  ws.onopen();
  commands.length = 0;
  return {
    tabA, tabB, records, commands,
    defer() { deferred = true; }, advance(ms) { now += ms; },
    flush() { deferred = false; for (const query of queries.splice(0)) query([tabA, tabB]); },
    resolve(index, tabs) { queries.splice(index, 1)[0](tabs); },
    emit(tab, payload = { repeatMode: 'NONE', shuffle: false }, documentId = `doc-${tab.id}`) {
      receive({ type: 'PLAYER_STATE', data: { title: `Track ${tab.id}`, status: 'playing' }, playbackControls: payload },
        { tab, documentId, frameId: 0, url: tab.url });
    },
    send(fields) { ws.onmessage({ data: JSON.stringify({ type: 'COMMAND', ...fields }) }); },
    last() { return records.filter(packet => packet.type === 'PLAYER_STATE').at(-1).data; },
    controls() { return records.filter(packet => packet.type === 'PLAYBACK_CONTROLS').at(-1)?.data; },
  };
}

test('publishes only selected-tab controls, drops changed targets and never retries guarded actions', () => {
  const b = browser();
  b.emit(b.tabA);
  const a = b.controls();
  assert.equal(a.repeatMode, 'NONE');
  assert.equal(a.shuffle, false);
  assert.ok(a.observedAt > 0);
  b.emit(b.tabB, { repeatMode: 'ONE', shuffle: true });
  assert.equal(b.last().title, 'Track 2');
  assert.equal(b.last().playbackControls, undefined);
  assert.equal(b.controls().target, a.target);
  b.send({ action: 'REPEAT', controlTarget: a.target });
  assert.deepEqual(b.commands.map(([tab, command, options]) => [tab, command.action, options.documentId]), [[1, 'REPEAT', 'doc-1']]);
  b.tabA.audible = false;
  b.send({ action: 'SHUFFLE', controlTarget: a.target });
  assert.equal(b.commands.length, 1);
  b.emit(b.tabB, { repeatMode: 'ONE' });
  const next = b.controls();
  assert.notEqual(next.target, a.target);
  assert.equal(next.repeatMode, 'ONE');
  assert.equal(next.shuffle, undefined);
  b.send({ action: 'SHUFFLE', controlTarget: next.target });
  assert.equal(b.commands.length, 1);
  b.tabB.url += '2';
  b.send({ action: 'REPEAT', controlTarget: next.target });
  assert.equal(b.commands.length, 1);
  b.emit(b.tabB, null, 'new-doc');
  assert.equal(b.controls(), null);
});

test('revokes once on a preferred-tab change and restores controls from the new document', () => {
  const b = browser();
  b.emit(b.tabA);
  const first = b.controls();
  assert.ok(first?.target);
  const start = b.records.length;
  b.tabA.audible = false;
  for (let i = 0; i < 3; i++) {
    b.advance(100);
    b.emit(b.tabA);
    b.send({ action: 'SHUFFLE', controlTarget: first.target });
  }
  assert.deepEqual(b.records.slice(start).map(packet => [packet.type, packet.data?.status ?? packet.data]), [
    ['PLAYER_STATE', 'playing'], ['PLAYBACK_CONTROLS', null],
    ['PLAYER_STATE', 'playing'], ['PLAYER_STATE', 'playing'],
  ]);
  assert.equal(b.controls(), null);
  assert.deepEqual(b.commands, []);
  b.emit(b.tabB, { repeatMode: 'ALL', shuffle: true });
  const next = b.controls();
  assert.ok(next?.target);
  assert.notEqual(next.target, first.target);
  assert.deepEqual([next.repeatMode, next.shuffle], ['ALL', true]);
  b.send({ action: 'SHUFFLE', controlTarget: first.target });
  b.send({ action: 'SHUFFLE', controlTarget: next.target });
  assert.deepEqual(b.commands, [[2, { type: 'TARGETED_CONTROL', action: 'SHUFFLE', page: b.tabB.url }, { documentId: 'doc-2' }]]);
});

test('revokes once and fences an older preferred-tab snapshot', () => {
  const b = browser();
  b.emit(b.tabA);
  assert.ok(b.controls()?.target);
  b.defer();
  b.tabA.audible = false;
  b.emit(b.tabA);
  b.resolve(0, [{ ...b.tabA }, { ...b.tabB }]);
  assert.equal(b.controls(), null);
  b.emit(b.tabB);
  const older = [{ ...b.tabA }, { ...b.tabB }];
  b.tabA.audible = true;
  b.emit(b.tabB);
  b.resolve(1, [{ ...b.tabA }, { ...b.tabB }]);
  b.resolve(0, older);
  assert.equal(b.controls(), null, 'older preferred snapshot must not republish an invalid binding');
  assert.deepEqual(b.records.filter(packet => packet.type === 'PLAYBACK_CONTROLS').slice(1).map(packet => packet.data), [null]);
  assert.deepEqual(b.commands, []);
});

test('a pending tab query cannot refresh an expired browser observation', () => {
  const b = browser();
  b.defer();
  b.emit(b.tabA);
  b.advance(3000);
  b.flush();
  assert.equal(b.controls().observedAt, 10_000);
  b.send({ action: 'REPEAT', controlTarget: b.controls().target });
  assert.deepEqual(b.commands, []);
});

test('deferred capability lookup cannot reorder or duplicate legacy telemetry', () => {
  const b = browser();
  b.defer();
  b.emit(b.tabA);
  b.emit(b.tabB);
  assert.deepEqual(b.records.filter(packet => packet.type === 'PLAYER_STATE').map(packet => packet.data.title), ['Track 1', 'Track 2']);
  b.flush();
  assert.deepEqual(b.records.filter(packet => packet.type === 'PLAYER_STATE').map(packet => packet.data.title), ['Track 1', 'Track 2']);
  assert.equal(b.controls().title, 'Track 1');
});

test('legacy actions keep the existing unguarded dispatch shape', () => {
  const b = browser();
  for (const action of ['PLAY', 'PAUSE', 'PLAY_PAUSE', 'NEXT', 'PREV', 'SET_VOLUME', 'MUTE', 'SEEK', 'PLAY_INDEX', 'CLEAR_QUEUE', 'REMOVE_INDEX', 'SEARCH', 'PLAY_LIKES', 'REPEAT', 'SHUFFLE']) {
    const packet = { action, timestamp: 123, payload: { value: 20, index: 1, query: 'fixture' } };
    b.send(packet);
    assert.deepEqual(b.commands.at(-1), [1, { type: 'COMMAND', ...packet }]);
  }
});

function adapter(hostname, { nativeShuffle = false, playlist = false, external = false, nativeAria = null } = {}) {
  const video = { loop: false, paused: false, ended: false, readyState: 4, volume: 0.5, duration: 100, currentTime: 10, addEventListener() {} };
  let repeat = 'NONE', shuffle = 'false', receive, repeatAvailable = true, shuffleAvailable = true;
  let repeatClicks = 0, shuffleClicks = 0;
  const sent = [], location = { hostname, href: `https://${hostname}/watch?v=fixture`, search: '?v=fixture' };
  const repeatButton = { click() { repeatClicks++; repeat = 'ALL'; } };
  const shuffleButton = { classList: { contains: () => false }, getAttribute: name => name === 'aria-pressed' ? (nativeShuffle ? nativeAria : shuffle) : null,
    click() { shuffleClicks++; shuffle = shuffle === 'true' ? 'false' : 'true'; } };
  const shuffleWrapper = { classList: { contains: () => false }, getAttribute: () => null,
    querySelector: selector => selector === 'button' ? shuffleButton : null,
    click() { assert.fail('Shuffle must click the native button'); } };
  const bar = { getAttribute: name => name === 'repeat-mode' ? repeat : name === 'shuffle-on' && nativeShuffle && shuffle === 'true' ? '' : null,
    hasAttribute: name => name === 'shuffle-on' && nativeShuffle && shuffle === 'true',
    querySelector: selector => selector === '.shuffle' && nativeShuffle && !external && shuffleAvailable ? shuffleWrapper : null,
    contains: node => !external && node === shuffleWrapper };
  const document = {
    title: 'Fixture - YouTube', addEventListener() {},
    querySelectorAll: selector => selector === 'video' ? [video] : [],
    querySelector(selector) {
      if (selector === 'video') return video;
      if (selector === 'ytmusic-player-bar') return hostname === 'music.youtube.com' ? bar : null;
      if (selector.includes('.repeat') || selector.includes("'Loop'")) return repeatAvailable && hostname === 'music.youtube.com' ? repeatButton : null;
      if (selector === 'ytd-playlist-panel-renderer') return playlist ? { querySelectorAll: () => [] } : null;
      if (selector.includes('.shuffle') && hostname === 'music.youtube.com') return shuffleAvailable ? (nativeShuffle ? shuffleWrapper : shuffleButton) : null;
      if (selector.includes("'Shuffle'") && playlist) return shuffleAvailable ? shuffleButton : null;
      return null;
    },
  };
  vm.runInNewContext(content, {
    Date, URL, URLSearchParams, location, document, setTimeout() {}, setInterval() {},
    MutationObserver: class { observe() {} }, console: { log() {}, warn() {} },
    window: { location, addEventListener() {} }, sessionStorage: { getItem() { return null; } },
    chrome: { runtime: { onMessage: { addListener(fn) { receive = fn; } }, sendMessage(msg) { sent.push(JSON.parse(JSON.stringify(msg))); return Promise.resolve(); } } },
  });
  return { video, location, request() { receive({ type: 'REQUEST_STATE' }); return sent.at(-1).playbackControls; },
    disable() { repeatAvailable = false; shuffleAvailable = false; },
    disableNativeShuffle() { shuffleButton.disabled = true; },
    send(action) { receive({ type: 'TARGETED_CONTROL', action, page: location.href }); },
    oldPage(action) { receive({ type: 'TARGETED_CONTROL', action, page: 'https://example.invalid/' }); },
    clicks() { return [repeatClicks, shuffleClicks]; } };
}

test('Music actions use the same controls as their readback; missing or unobservable controls are not actionable', () => {
  const m = adapter('music.youtube.com');
  assert.deepEqual(m.request(), { repeatMode: 'NONE', shuffle: false });
  m.oldPage('REPEAT');
  m.send('REPEAT'); m.send('SHUFFLE');
  assert.deepEqual(m.clicks(), [1, 1]);
  assert.deepEqual(m.request(), { repeatMode: 'ALL', shuffle: true });
  m.disable();
  assert.deepEqual(m.request(), {});
  m.send('REPEAT'); m.send('SHUFFLE');
  assert.deepEqual(m.clicks(), [1, 1]);
});

test('Music reads native Shuffle on the player bar and clicks only its usable native button', () => {
  const m = adapter('music.youtube.com', { nativeShuffle: true, nativeAria: 'false' });
  assert.deepEqual(m.request(), { repeatMode: 'NONE', shuffle: false });
  m.send('SHUFFLE');
  assert.deepEqual(m.request(), { repeatMode: 'NONE', shuffle: true });
  m.send('SHUFFLE');
  assert.deepEqual(m.request(), { repeatMode: 'NONE', shuffle: false });
  assert.deepEqual(m.clicks(), [0, 2]);
  m.disableNativeShuffle();
  assert.deepEqual(m.request(), { repeatMode: 'NONE' });
  m.send('SHUFFLE');
  assert.deepEqual(m.clicks(), [0, 2]);

  const decoy = adapter('music.youtube.com', { nativeShuffle: true, external: true, nativeAria: 'true' });
  assert.deepEqual(decoy.request(), { repeatMode: 'NONE' });
  decoy.send('SHUFFLE');
  assert.deepEqual(decoy.clicks(), [0, 0]);
});

test('ordinary YouTube playlist Shuffle still uses the pressed state of its own control', () => {
  const y = adapter('www.youtube.com', { playlist: true });
  assert.deepEqual(y.request(), { shuffle: false });
  y.send('SHUFFLE');
  assert.deepEqual(y.request(), { shuffle: true });
  y.send('SHUFFLE');
  assert.deepEqual(y.request(), { shuffle: false });
  assert.deepEqual(y.clicks(), [0, 2]);
});

test('ordinary YouTube can observe/toggle track loop; absent playlist shuffle stays unsupported', () => {
  const y = adapter('www.youtube.com');
  y.disable();
  assert.deepEqual(y.request(), { repeatMode: 'NONE' });
  y.send('REPEAT'); y.send('SHUFFLE');
  assert.equal(y.video.loop, true);
  assert.deepEqual(y.request(), { repeatMode: 'ONE' });
  assert.deepEqual(y.clicks(), [0, 0]);
});
