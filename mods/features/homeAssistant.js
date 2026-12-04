// Publishes what TizenTube is playing to Home Assistant (sensor.tizentube_tv).
// URL and long-lived token are typed by the user in the TizenTube settings
// (Home Assistant > Configure) and kept only in this TV's localStorage.
import { configRead, configWrite } from '../config.js';
import resolveCommand from '../resolveCommand.js';
import { searchFirstVideo } from '../utils/innerTubeCalls.js';

const HA_BUILD = '1.17.0';
const ENTITY = 'sensor.tizentube_tv';
const TICK_MS = 3000;
const HEARTBEAT_MS = 30000;

const metaCache = {};
const metaPending = {};
const LAST_KEY = 'tt-ha-last';
function readLast() {
    try { return JSON.parse(window.localStorage[LAST_KEY]) || {}; } catch (e) { return {}; }
}
let lastSavedAt = 0;
function rememberLast(snap) {
    if (!snap.video_id || snap.state === 'idle' || snap.state === 'stopped') return;
    const now = Date.now();
    if (now - lastSavedAt < 10000) return;
    lastSavedAt = now;
    try {
        window.localStorage[LAST_KEY] = JSON.stringify({
            id: snap.video_id, title: snap.title, channel: snap.channel, pos: snap.position, dur: snap.duration
        });
    } catch (e) { }
}

let lastSignature = null;
let lastSentAt = 0;
let lastResult = '';
let lastCommand = '';
let lastPoll = '';
let lastOutcome = '';
const COMMAND_ENTITY = 'input_text.tizentube_comando';
const COMMAND_POLL_MS = 4000;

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
    snap.video_id = data.video_id;
    snap.title = data.title || '';
    snap.channel = data.author || '';
    if (!snap.title || !snap.channel) {
        let det = null;
        try { det = player.getPlayerResponse && player.getPlayerResponse().videoDetails; } catch (e) { }
        if (det) {
            snap.title = snap.title || det.title || '';
            snap.channel = snap.channel || det.author || '';
        }
    }
    if (!snap.title || !snap.channel) {
        const c = metaCache[data.video_id];
        if (c) {
            snap.title = snap.title || c.title;
            snap.channel = snap.channel || c.channel;
        } else if (!metaPending[data.video_id]) {
            // last resort: YouTube oEmbed (same origin as the page, no key needed)
            metaPending[data.video_id] = true;
            fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + data.video_id))
                .then(function (r) { return r.json(); })
                .then(function (j) { metaCache[data.video_id] = { title: j.title || '', channel: j.author_name || '' }; })
                .catch(function () { metaCache[data.video_id] = { title: '', channel: '' }; });
        }
    }
    let pos = 0;
    let dur = 0;
    try { pos = Number(player.getCurrentTime && player.getCurrentTime()) || 0; } catch (e) { }
    try { dur = Number(player.getDuration && player.getDuration()) || 0; } catch (e) { }
    if (video) {
        if (!pos) pos = video.currentTime || 0;
        if (!dur) dur = isFinite(video.duration) ? video.duration : 0;
    }
    snap.position = Math.floor(pos);
    snap.duration = Math.floor(dur);
    let num = null;
    try { num = player.getPlayerState && player.getPlayerState(); } catch (e) { }
    if (st.isEnded) snap.state = 'stopped';
    else if (st.isPlaying || st.isBuffering) snap.state = 'playing';
    else if (st.isPaused) snap.state = 'paused';
    else if (num === 1 || num === 3) snap.state = 'playing';
    else if (num === 2) snap.state = 'paused';
    else if (num === 0) snap.state = 'stopped';
    else snap.state = (video && !video.paused) ? 'playing' : 'paused';
    return snap;
}

// Webhook mode (no token): an <img> GET is "passive" mixed content, so it is
// allowed from the https YouTube page to an http Home Assistant.
function haBeacon(snap) {
    const base = haBase();
    const hook = configRead('haWebhook');
    const q = {
        state: snap.state, title: snap.title, channel: snap.channel, video_id: snap.video_id,
        position: snap.position, duration: snap.duration,
        ultimo_comando: lastCommand, esito_comando: lastOutcome, ultimo_video_id: readLast().id || '', ultima_posizione: readLast().pos || 0, t: Date.now()
    };
    const qs = Object.keys(q).map(function (k) { return k + '=' + encodeURIComponent(q[k]); }).join('&');
    return new Promise(function (resolve) {
        const img = new Image();
        let done = false;
        const fin = function () { if (!done) { done = true; lastResult = 'webhook inviato'; resolve('webhook inviato'); } };
        img.onload = fin; img.onerror = fin;
        setTimeout(fin, 3000);
        img.src = base + '/api/webhook/' + encodeURIComponent(hook) + '?' + qs;
    });
}

export function haSend(snap, force) {
    const base = haBase();
    const token = configRead('haToken');
    if (base && configRead('haWebhook')) return haBeacon(snap);
    if (!base || !token) return Promise.resolve('missing');
    const body = {
        state: snap.state,
        attributes: {
            friendly_name: 'TizenTube TV',
            build: HA_BUILD,
            icon: 'mdi:youtube-tv',
            title: snap.title,
            channel: snap.channel,
            video_id: snap.video_id,
            position: snap.position,
            duration: snap.duration,
            entity_picture: snap.video_id ? 'https://i.ytimg.com/vi/' + snap.video_id + '/hqdefault.jpg' : null,
            ultimo_comando: lastCommand,
            esito_comando: lastOutcome,
            ultimo_poll: lastPoll,
            ultimo_video_id: readLast().id || '',
            ultimo_video_titolo: readLast().title || '',
            ultimo_video_canale: readLast().channel || '',
            ultima_posizione: readLast().pos || 0,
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
    rememberLast(snap);
    const sig = snap.state + '|' + snap.video_id + '|' + snap.title;
    const now = Date.now();
    const changed = sig !== lastSignature;
    const heartbeat = now - lastSentAt >= HEARTBEAT_MS; // also when idle: lets HA tell a closed app from an idle one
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

window.ttShowHaConfig = function () { showHaConfig(); };

// --- Settings overlay (HTML inputs so the TV on-screen keyboard works) ---
export function showHaConfig() {
    if (document.getElementById('tt-ha-config')) return;
    const box = document.createElement('div');
    box.id = 'tt-ha-config';
    box.style.cssText = 'position:fixed;left:15%;top:15%;width:70%;padding:30px;background:#202020;color:#fff;z-index:99999;font-size:28px;border-radius:12px;font-family:sans-serif';
    box.innerHTML =
        '<div style="font-size:34px;margin-bottom:20px">Home Assistant <span style="font-size:20px;opacity:.6">build ' + HA_BUILD + '</span></div>' +
        '<div>URL (es. http://192.168.86.28:8123)</div>' +
        '<input id="tt-ha-url" type="text" style="width:100%;font-size:28px;margin:8px 0 20px;padding:8px">' +
        '<div>Token di accesso a lunga durata</div>' +
        '<input id="tt-ha-token" type="text" style="width:100%;font-size:28px;margin:8px 0 20px;padding:8px">' +
        '<div>Webhook ID (solo se HA è http: al posto del token)</div>' +
        '<input id="tt-ha-hook" type="text" style="width:100%;font-size:28px;margin:8px 0 20px;padding:8px">' +
        '<button id="tt-ha-save" style="font-size:28px;padding:10px 30px;margin-right:20px">Salva e prova</button>' +
        '<button id="tt-ha-close" style="font-size:28px;padding:10px 30px">Chiudi</button>' +
        '<div id="tt-ha-msg" style="margin-top:20px;min-height:36px"></div>';
    document.body.appendChild(box);
    const urlI = document.getElementById('tt-ha-url');
    const tokI = document.getElementById('tt-ha-token');
    const hookI = document.getElementById('tt-ha-hook');
    hookI.value = configRead('haWebhook') || '';
    const msg = document.getElementById('tt-ha-msg');
    urlI.value = configRead('haUrl') || '';
    tokI.value = '';
    let lastFocused = urlI;
    const guard = setInterval(function () {
        // YouTube tends to grab focus back: keep it inside the popup
        if (!box.contains(document.activeElement)) lastFocused.focus();
    }, 400);
    const close = function () {
        clearInterval(guard);
        window.removeEventListener('keydown', onKey, true);
        box.remove();
    };
    const onKey = function (e) {
        // swallow everything so YouTube / spatial navigation do not react
        e.stopImmediatePropagation();
        if (e.keyCode === 10009 || e.keyCode === 27) {
            if (e.keyCode === 27 && document.activeElement && document.activeElement.tagName === 'INPUT') return;
            e.preventDefault(); close(); return;
        }
        if (e.keyCode === 38) { e.preventDefault(); focusMove(-1); }
        else if (e.keyCode === 40) { e.preventDefault(); focusMove(1); }
        else if (e.keyCode === 13 && document.activeElement && document.activeElement.tagName === 'BUTTON') {
            e.preventDefault();
            document.activeElement.click();
        }
    };
    const items = [urlI, tokI, hookI, document.getElementById('tt-ha-save'), document.getElementById('tt-ha-close')];
    function focusMove(d) {
        let i = items.indexOf(document.activeElement);
        i = Math.max(0, Math.min(items.length - 1, (i < 0 ? 0 : i) + d));
        lastFocused = items[i];
        items[i].focus();
    }
    tokI.addEventListener('focus', function () {
        if (tokI.value === '********') tokI.value = '';
        tokI.select();
    });
    tokI.placeholder = configRead('haToken') ? '(token già salvato, lascia vuoto per tenerlo)' : '';
    window.addEventListener('keydown', onKey, true);
    document.getElementById('tt-ha-close').onclick = close;
    document.getElementById('tt-ha-save').onclick = function () {
        configWrite('haUrl', urlI.value.trim());
        configWrite('haWebhook', hookI.value.trim());
        if (tokI.value && tokI.value.indexOf('*') !== 0) configWrite('haToken', tokI.value.trim());
        configWrite('haEnabled', true);
        msg.textContent = 'Provo...';
        haSend(snapshot()).then(function (r) {
            if (r === 'webhook inviato') {
                msg.textContent = 'Inviato al webhook. Controlla sensor.tizentube_tv in HA (la TV non può leggere la risposta).';
                return;
            }
            if (r === 'HTTP 200' || r === 'HTTP 201') {
                msg.textContent = 'OK: sensor.tizentube_tv aggiornato';
                return;
            }
            msg.textContent = 'Risultato: ' + r + ' - diagnosi...';
            if (r.indexOf('HTTP') === 0) { msg.textContent = 'Risultato: ' + r + (r === 'HTTP 401' ? ' (token errato)' : ''); return; }
            diagnose(urlI.value.trim(), msg);
        });
    };
    urlI.focus();
}


// --- Commands from Home Assistant ---
// HA writes into input_text.tizentube_comando (create the helper, max 255 chars):
//   cerca: <testo>   searches YouTube and plays the first video
//   video: <id|url>  plays that video
//   play | pausa | stop
function haCall(path, method, body) {
    const base = haBase();
    const token = configRead('haToken');
    return fetch(base + path, {
        method: method,
        headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
    });
}

function playVideo(videoId, params) {
    const ep = { videoId: videoId };
    if (params) ep.params = params;
    resolveCommand({ watchEndpoint: ep });
}


function parseTime(str) {
    const parts = String(str).trim().split(':');
    if (!parts.length || parts.some(function (p) { return !/^\d+(\.\d+)?$/.test(p); })) return null;
    let sec = 0;
    parts.forEach(function (p) { sec = sec * 60 + parseFloat(p); });
    return sec;
}

function seekAbs(sec) {
    const player = document.querySelector('.html5-video-player');
    const video = document.querySelector('video');
    if (sec < 0) sec = 0;
    if (player && typeof player.seekTo === 'function') player.seekTo(sec, true);
    else if (video) video.currentTime = sec;
}

function currentPos() {
    const player = document.querySelector('.html5-video-player');
    const video = document.querySelector('video');
    let pos = 0;
    try { pos = Number(player && player.getCurrentTime && player.getCurrentTime()) || 0; } catch (e) { }
    if (!pos && video) pos = video.currentTime || 0;
    return pos;
}

// start a video and, once it is really loaded, jump to a position
function playVideoAt(videoId, params, pos) {
    playVideo(videoId, params);
    if (!pos) return;
    let tries = 0;
    const iv = setInterval(function () {
        tries++;
        const sn = snapshot();
        if (sn.video_id === videoId && sn.duration > 0) {
            clearInterval(iv);
            seekAbs(pos);
        } else if (tries > 40) clearInterval(iv);
    }, 500);
}

function runCommand(text) {
    lastCommand = text;
    // a bare YouTube link (youtu.be, watch?v=, shorts, live, embed) just plays
    const direct = text.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s]*&)?v=|shorts\/|live\/|embed\/))([A-Za-z0-9_-]{11})/);
    const m = text.match(/^\s*([a-zàè]+)\s*:?\s*([\s\S]*)$/i);
    const verb = direct ? 'video' : (m ? m[1].toLowerCase() : '');
    const arg = direct ? direct[1] : (m ? m[2].trim() : '');
    const video = document.querySelector('video');
    try {
        if (verb === 'pausa' || verb === 'pause') { if (video) video.pause(); lastOutcome = 'ok'; }
        else if (verb === 'play') { if (video) video.play(); lastOutcome = 'ok'; }
        else if (verb === 'stop') {
            if (video) video.pause();
            window.history.back();
            lastOutcome = 'ok';
        }
        else if (verb === 'video') {
            const id = (arg.match(/(?:v=|youtu\.be\/|^)([A-Za-z0-9_-]{11})(?:[&?#@]|$)/) || [])[1];
            const at = (arg.match(/@(\d+)\s*$/) || [])[1];
            if (!id) { lastOutcome = 'id non valido'; }
            else { playVideoAt(id, null, at ? Number(at) : 0); lastOutcome = 'ok'; }
        }
        else if (verb === 'riprendi') {
            const last = readLast();
            if (!last.id) { lastOutcome = 'nessun video salvato'; }
            else { playVideoAt(last.id, null, Math.max(0, (last.pos || 0) - 5)); lastOutcome = 'ok: ' + last.id + ' @' + (last.pos || 0); }
        }
        else if (verb === 'avanti' || verb === 'indietro') {
            const n = arg ? parseTime(arg) : 10;
            if (!document.querySelector('video') || n === null) { lastOutcome = 'nessun video o valore non valido'; }
            else { seekAbs(currentPos() + (verb === 'avanti' ? n : -n)); lastOutcome = 'ok'; }
        }
        else if (verb === 'vai') {
            const t = parseTime(arg.replace(/^a\s*:?\s*/i, ''));
            if (!document.querySelector('video') || t === null) { lastOutcome = 'nessun video o tempo non valido'; }
            else { seekAbs(t); lastOutcome = 'ok'; }
        }
        else if (verb === 'velocità' || verb === 'velocita' || verb === 'speed') {
            const v = parseFloat(String(arg).replace(',', '.'));
            if (!video || !(v >= 0.25 && v <= 2)) { lastOutcome = 'velocita non valida (0.25-2)'; }
            else { video.playbackRate = v; lastOutcome = 'ok'; }
        }
        else if (verb === 'cerca' || verb === 'search') {
            if (!arg) { lastOutcome = 'testo mancante'; }
            else {
                lastOutcome = 'cerco...';
                searchFirstVideo(arg).then(function (r) {
                    if (r) { playVideo(r.videoId, r.params); lastOutcome = 'ok: ' + r.videoId; }
                    else lastOutcome = 'nessun risultato';
                    haSend(snapshot());
                });
            }
        }
        else lastOutcome = 'comando sconosciuto';
    } catch (e) {
        lastOutcome = 'errore: ' + (e && e.message ? e.message : e);
    }
    haSend(snapshot());
}

function pollCommand() {
    if (!configRead('haEnabled') || !haBase() || !configRead('haToken')) return;
    haCall('/api/states/' + COMMAND_ENTITY, 'GET').then(function (r) {
        lastPoll = 'HTTP ' + r.status + ' ' + new Date().toISOString();
        if (!r.ok) return null;
        return r.json();
    }).then(function (st) {
        if (!st || !st.state || st.state === 'unknown' || st.state === 'unavailable') return;
        const text = String(st.state);
        if (!text.trim()) return;
        return haCall('/api/services/input_text/set_value', 'POST', { entity_id: COMMAND_ENTITY, value: '' })
            .then(function () { runCommand(text); });
    }).catch(function (e) { lastPoll = 'errore ' + (e && e.message ? e.message : e); });
}

setInterval(pollCommand, COMMAND_POLL_MS);


// Tells apart "HA unreachable", "blocked as mixed content" and "blocked by CORS".
function diagnose(base, msg) {
    base = base.replace(/\/+$/, '');
    const pageHttps = window.location.protocol === 'https:';
    const isHttpTarget = base.indexOf('http://') === 0;
    let noCors = 'no';
    let imgOk = 'no';
    const done = function () {
        let hint;
        if (imgOk === 'no' && noCors === 'no') hint = 'HA non raggiungibile: controlla indirizzo e porta';
        else if (noCors === 'no') hint = 'bloccata come contenuto misto (pagina https, HA http): serve HA in https';
        else hint = 'HA raggiungibile ma blocca CORS: aggiungi https://www.youtube.com a cors_allowed_origins in HA';
        msg.textContent = 'Diagnosi: ' + hint + ' [pagina ' + window.location.protocol + ', HA ' + (isHttpTarget ? 'http' : 'https') + ', img ' + imgOk + ', no-cors ' + noCors + ']';
    };
    let pending = 2;
    const step = function () { if (--pending === 0) done(); };
    const img = new Image();
    img.onload = function () { imgOk = 'si'; step(); };
    img.onerror = function () { step(); };
    img.src = base + '/static/icons/favicon.ico?x=' + Date.now();
    fetch(base + '/manifest.json', { mode: 'no-cors' }).then(function () { noCors = 'si'; step(); }, function () { step(); });
    setTimeout(function () { if (pending > 0) { pending = 1; step(); } }, 6000);
}
