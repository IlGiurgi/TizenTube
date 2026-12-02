// Publishes what TizenTube is playing to Home Assistant (sensor.tizentube_tv).
// URL and long-lived token are typed by the user in the TizenTube settings
// (Home Assistant > Configure) and kept only in this TV's localStorage.
import { configRead, configWrite } from '../config.js';

const ENTITY = 'sensor.tizentube_tv';
const TICK_MS = 3000;
const HEARTBEAT_MS = 30000;

let lastSignature = null;
let lastSentAt = 0;
let lastResult = '';

function haBase() {
    return String(configRead('haUrl') || '').replace(/\/+$/, '');
}

function snapshot() {
    const player = document.querySelector('.html5-video-player');
    const video = document.querySelector('video');
    const onWatch = window.location.href.indexOf('watch') !== -1;
    const snap = { state: 'idle', title: '', channel: '', video_id: '', position: 0, duration: 0 };
    if (!player || !onWatch || typeof player.getPlayerStateObject !== 'function') return snap;
    let st = {};
    let data = {};
    try { st = player.getPlayerStateObject() || {}; } catch (e) { }
    try { data = player.getVideoData() || {}; } catch (e) { }
    if (!data.video_id) return snap;
    snap.title = data.title || '';
    snap.channel = data.author || '';
    snap.video_id = data.video_id;
    if (video) {
        snap.position = Math.floor(video.currentTime || 0);
        snap.duration = Math.floor(isFinite(video.duration) ? video.duration : 0);
    }
    if (st.isEnded) snap.state = 'stopped';
    else if (st.isPlaying || st.isBuffering) snap.state = 'playing';
    else if (st.isPaused) snap.state = 'paused';
    else snap.state = (video && !video.paused) ? 'playing' : 'paused';
    return snap;
}

export function haSend(snap, force) {
    const base = haBase();
    const token = configRead('haToken');
    if (!base || !token) return Promise.resolve('missing');
    const body = {
        state: snap.state,
        attributes: {
            friendly_name: 'TizenTube TV',
            icon: 'mdi:youtube-tv',
            title: snap.title,
            channel: snap.channel,
            video_id: snap.video_id,
            position: snap.position,
            duration: snap.duration,
            entity_picture: snap.video_id ? 'https://i.ytimg.com/vi/' + snap.video_id + '/hqdefault.jpg' : null,
            updated: new Date().toISOString()
        }
    };
    return fetch(base + '/api/states/' + ENTITY, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    }).then(function (r) {
        lastResult = 'HTTP ' + r.status;
        return lastResult;
    }).catch(function (e) {
        lastResult = 'Errore rete (' + (e && e.message ? e.message : e) + ')';
        return lastResult;
    });
}

export function haLastResult() { return lastResult; }

function tick(force) {
    if (!configRead('haEnabled')) return;
    const snap = snapshot();
    const sig = snap.state + '|' + snap.video_id;
    const now = Date.now();
    const changed = sig !== lastSignature;
    const heartbeat = snap.state === 'playing' && now - lastSentAt >= HEARTBEAT_MS;
    if (!changed && !heartbeat && !force) return;
    lastSignature = sig;
    lastSentAt = now;
    haSend(snap);
}

function attach() {
    const player = document.querySelector('.html5-video-player');
    if (!player) return setTimeout(attach, 500);
    player.addEventListener('onStateChange', function () { setTimeout(tick, 300); });
}

attach();
window.addEventListener('hashchange', function () { setTimeout(tick, 500); });
window.addEventListener('beforeunload', function () {
    if (configRead('haEnabled')) haSend({ state: 'idle', title: '', channel: '', video_id: '', position: 0, duration: 0 });
});
setInterval(tick, TICK_MS);

// --- Settings overlay (HTML inputs so the TV on-screen keyboard works) ---
export function showHaConfig() {
    if (document.getElementById('tt-ha-config')) return;
    const box = document.createElement('div');
    box.id = 'tt-ha-config';
    box.style.cssText = 'position:fixed;left:15%;top:15%;width:70%;padding:30px;background:#202020;color:#fff;z-index:99999;font-size:28px;border-radius:12px;font-family:sans-serif';
    box.innerHTML =
        '<div style="font-size:34px;margin-bottom:20px">Home Assistant</div>' +
        '<div>URL (es. http://192.168.86.28:8123)</div>' +
        '<input id="tt-ha-url" type="text" style="width:100%;font-size:28px;margin:8px 0 20px;padding:8px">' +
        '<div>Token di accesso a lunga durata</div>' +
        '<input id="tt-ha-token" type="text" style="width:100%;font-size:28px;margin:8px 0 20px;padding:8px">' +
        '<button id="tt-ha-save" style="font-size:28px;padding:10px 30px;margin-right:20px">Salva e prova</button>' +
        '<button id="tt-ha-close" style="font-size:28px;padding:10px 30px">Chiudi</button>' +
        '<div id="tt-ha-msg" style="margin-top:20px;min-height:36px"></div>';
    document.body.appendChild(box);
    const urlI = document.getElementById('tt-ha-url');
    const tokI = document.getElementById('tt-ha-token');
    const msg = document.getElementById('tt-ha-msg');
    urlI.value = configRead('haUrl') || '';
    tokI.value = configRead('haToken') ? '********' : '';
    const close = function () {
        document.removeEventListener('keydown', onKey, true);
        box.remove();
    };
    const onKey = function (e) {
        if (!box.contains(document.activeElement) && e.keyCode !== 10009 && e.keyCode !== 27) return;
        if (e.keyCode === 10009 || e.keyCode === 27) {
            if (document.activeElement && document.activeElement.tagName === 'INPUT' && e.keyCode === 27) return;
            e.preventDefault(); e.stopPropagation(); close(); return;
        }
        if (e.keyCode === 38) { e.preventDefault(); e.stopPropagation(); focusMove(-1); }
        else if (e.keyCode === 40) { e.preventDefault(); e.stopPropagation(); focusMove(1); }
        else e.stopPropagation();
    };
    const items = [urlI, tokI, document.getElementById('tt-ha-save'), document.getElementById('tt-ha-close')];
    function focusMove(d) {
        let i = items.indexOf(document.activeElement);
        i = Math.max(0, Math.min(items.length - 1, (i < 0 ? 0 : i) + d));
        items[i].focus();
    }
    document.addEventListener('keydown', onKey, true);
    document.getElementById('tt-ha-close').onclick = close;
    document.getElementById('tt-ha-save').onclick = function () {
        configWrite('haUrl', urlI.value.trim());
        if (tokI.value && tokI.value !== '********') configWrite('haToken', tokI.value.trim());
        configWrite('haEnabled', true);
        msg.textContent = 'Provo...';
        haSend(snapshot()).then(function (r) {
            msg.textContent = r === 'HTTP 200' || r === 'HTTP 201'
                ? 'OK: sensor.tizentube_tv aggiornato'
                : 'Risultato: ' + r;
        });
    };
    urlI.focus();
}
