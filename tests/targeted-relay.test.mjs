import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { YouTubeDaemon } from '../dist/daemon.js';

class Socket extends EventEmitter {
  readyState = 1;
  messages = [];
  send(raw) { this.messages.push(JSON.parse(raw)); }
  packet(packet) { this.emit('message', JSON.stringify(packet)); }
  connectBrowser() { this.packet({ type: 'CLIENT_CONNECTED', client: 'Chrome Extension' }); }
}

function relay() {
  const daemon = new YouTubeDaemon();
  const socket = () => {
    const peer = new Socket();
    daemon.handleConnection(peer);
    return peer;
  };
  return { socket };
}

const playbackControls = { target: 'fixture:1', observedAt: 123, repeatMode: 'NONE', shuffle: false };
const publish = (socket, data) => socket.packet({ type: 'PLAYER_STATE', data });
const observe = (socket, data) => socket.packet({ type: 'PLAYBACK_CONTROLS', data });
const reports = socket => socket.messages.filter(packet => packet.type === 'PLAYBACK_CONTROLS');

test('targeted commands go only to the browser; legacy commands still broadcast', () => {
  const r = relay();
  const browser = r.socket(), herdr = r.socket(), pi = r.socket();
  browser.connectBrowser();
  observe(browser, { ...playbackControls, observedAt: Date.now() });
  for (const socket of [browser, herdr, pi]) socket.messages = [];
  const guarded = { type: 'COMMAND', action: 'REPEAT', controlTarget: 'fixture:1' };
  herdr.packet(guarded);
  assert.deepEqual(browser.messages, [guarded]);
  assert.deepEqual(pi.messages, []);
  assert.deepEqual(herdr.messages, []);
  const legacy = { type: 'COMMAND', action: 'SHUFFLE' };
  herdr.packet(legacy);
  assert.deepEqual(browser.messages, [guarded, legacy]);
  assert.deepEqual(pi.messages, [legacy]);
  herdr.packet({ ...guarded, action: 'TOGGLE_PIP' });
  assert.deepEqual(browser.messages, [guarded, legacy]);
});

test('revoked or wrong targets never reach a replacement legacy browser', () => {
  const r = relay(), browser = r.socket(), herdr = r.socket();
  browser.connectBrowser();
  observe(browser, { ...playbackControls, observedAt: Date.now() });
  const guarded = { type: 'COMMAND', action: 'REPEAT', controlTarget: playbackControls.target };
  herdr.packet({ ...guarded, controlTarget: 'wrong:1' });
  assert.equal(browser.messages.some(p => p.type === 'COMMAND'), false);
  const legacy = r.socket();
  legacy.connectBrowser();
  herdr.packet(guarded);
  assert.equal(legacy.messages.some(p => p.type === 'COMMAND'), false);
});

test('control observations survive unrelated deltas without becoming fresh and clear on explicit revocation, replacement and loss', () => {
  const r = relay(), browser = r.socket(), herdr = r.socket();
  browser.connectBrowser();
  publish(browser, { status: 'playing', title: 'Legacy' });
  observe(browser, playbackControls);
  assert.deepEqual(reports(herdr).at(-1).data, playbackControls);
  publish(browser, { isPip: true });
  assert.equal(reports(herdr).length, 1);
  assert.deepEqual(r.socket().messages.at(-1).data, playbackControls);
  observe(herdr, { ...playbackControls, target: 'ignored' });
  assert.deepEqual(r.socket().messages.at(-1).data, playbackControls);
  observe(browser, null);
  assert.equal(reports(herdr).at(-1).data, null);
  observe(browser, playbackControls);
  const replacement = r.socket();
  replacement.connectBrowser();
  assert.equal(reports(herdr).at(-1).data, null);
  assert.deepEqual(reports(r.socket()), []);
  observe(replacement, playbackControls);
  replacement.emit('error', Error('fixture disconnect'));
  assert.equal(reports(herdr).at(-1).data, null);
  assert.deepEqual(reports(r.socket()), []);
  browser.connectBrowser();
  observe(browser, playbackControls);
  browser.emit('close');
  assert.equal(reports(herdr).at(-1).data, null);
  assert.equal(herdr.messages.filter(packet => packet.type === 'PLAYER_STATE').at(-1).data.status, 'disconnected');
});
