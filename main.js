'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
    Platform,
    Plugin,
    PluginSettingTab,
    Setting,
    Notice,
    TFolder,
    TFile,
    normalizePath,
    AbstractInputSuggest,
    editorLivePreviewField,
} = require('obsidian');
const { ViewPlugin, Decoration, WidgetType } = require('@codemirror/view');
const { RangeSetBuilder } = require('@codemirror/state');
const DEFAULT_SETTINGS = {
    videoDirectory: '',
        playerPath: 'nanachi-player.exe',
    videoExtensions: ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm'],
        snapshotResolution: 'none',
        snapshotQuality: 90,
        snapshotSubtitle: true,
        snapshotFolder: '',
};
const PLAY_NOTICE_MS = 3000;
const TIMING = {
    quickMs: 15000,
    openMs: 40000,
    captureMs: 40000,
};
const SNAP_FORMAT = 'jpg';
const SNAP_API_FORMAT = 'jpeg';
const SNAP_QUALITY_MIN = 20;
const SNAP_PX_1K = 1920 * 1080;
const SNAP_PX_2K = 2560 * 1440;
const SNAP_PX_TARGET = { none: 0, '2k': SNAP_PX_2K, '1k': SNAP_PX_1K };
const SNAP_RESOLUTION_OPTIONS = {
    none: '不操作',
    '2k': '缩放到 2K（2560x1440）',
    '1k': '缩放到 1K（1920x1080）',
};
const SNAP_NAME_MAX = 24;
const snapShortName = (keyword) => [...keyword].slice(0, SNAP_NAME_MAX).join('');
const SNAP_NAME_BAD = /[\\/:*?"<>|]/g;
const FILM_ICON = 'film';
const CLOCK_ICON = 'clock';
const SCISSORS_ICON = 'scissors';
const CAMERA_ICON = 'camera';
const FOLDER_ICON = 'folder-open';
const NO_PLAYER_MESSAGE =
    '没找到正在播放的视频：请先用链接打开一部，或在 nanachi player 的「更多设置」里打开「允许本机插件控制」';
const WINDOW_AMBIGUOUS_MESSAGE = '同一部视频同时开在多个窗口里，请先关掉多余的窗口再试';
const LINK_EXISTS_MESSAGE = '无法插入，当前位置已存在视频链接！';
const DURATION_EXCEEDED_MESSAGE = '该时间点超出视频总时长！';
const DELETE_HINT_MESSAGE = '请在视频链接上右键选择删除！';
const KEYWORD_BAD = /[{}&|\n]/;
const SKIP_SELECTOR = 'pre, code, a';
const STALE_MESSAGE = '画面已经切换，本次操作作废（没有重试）';
const TIMEOUT_MESSAGE = '播放器没有响应，请确认 nanachi player 是否正常';
const CLIENT_TIMEOUT_MESSAGE = '等播放器太久，已放弃本次操作（可以再试一次）';
const ENGINE_MESSAGE = '播放器引擎起不来（找不到或不兼容的 mpv）';
const PROTOCOL_MESSAGE = '播放器返回了不合约定的响应，请升级 nanachi player';
const OLD_PLAYER_MESSAGE = 'nanachi player 版本太旧，请升级后再试';
const SNAP_TIME_ONLY_MESSAGE = '请在时间节点上操作！';
const ACTIVATE_WINDOW_MESSAGE = '请激活需要插入的视频窗口！';
const SNAP_NO_IMAGE_MESSAGE = '截图失败：这一帧没有取到';
const SNAP_SAVE_FAILED_MESSAGE = '截图失败：图片没能写进仓库';
const SNAP_FOLDER_MISSING_MESSAGE = '截图保存目录不存在';
const NOTICE_PREFIX = 'Nanachi Linker：';
const notice = (msg, timeout) => new Notice(NOTICE_PREFIX + msg, timeout);
const fileExists = (p) => fs.promises.access(p).then(() => true, () => false);
const createLinkRegex = () =>
    /\{@([^}&\n|]+?)(?:&((?:\d{1,2}:\d{2}(?::\d{2})?)(?:\|\d{1,2}:\d{2}(?::\d{2})?)*))?\}/g;
const splitTimes = (t) => (t ? t.split('|') : []);
function parseTimeToSeconds(t) {
    let s = 0;
    if (t) for (const n of t.split(':')) s = s * 60 + (Number(n) || 0);
    return s;
}
const buildTooltip = (k, times) =>
    times.length ? `nanachi player 播放：${k} @ ${times.join(' / ')}` : `nanachi player 播放：${k}`;
function formatTime(seconds) {
    const t = Math.max(0, Math.floor(Number(seconds) || 0));
    const pad = (n) => String(n).padStart(2, '0');
    return (
        (t >= 3600 ? Math.floor(t / 3600) + ':' : '') +
        pad(Math.floor((t % 3600) / 60)) +
        ':' +
        pad(t % 60)
    );
}
const keywordOf = (file) => path.basename(file, path.extname(file));
function normalizeExtensions(list) {
    const out = [];
    for (const raw of list) {
        const s = String(raw ?? '').trim().toLowerCase();
        if (s) out.push(s[0] === '.' ? s : '.' + s);
    }
    return out;
}
function buildLinkDom(keyword, times, onPlay, onContextMenu) {
    const wrap = document.createElement('span');
    wrap.className = 'nanachi-linker-link';
    wrap.setAttribute('role', 'button');
    wrap.title = buildTooltip(keyword, times);
            wrap.addEventListener('mousedown', (e) => e.preventDefault());
    wrap.addEventListener('click', (e) => {
        e.preventDefault();
                onPlay(times[0] ?? '', true);
    });
    if (onContextMenu) {
        wrap.addEventListener('contextmenu', (e) => {
                                    const el = e.target.closest('.nanachi-linker-time');
            onContextMenu(el ? el.nlTime : -1);
        });
    }
    wrap.appendChild(document.createTextNode(`(🎞${keyword}${times.length ? '-' : ''}`));
    times.forEach((t, i) => {
        if (i) wrap.appendChild(document.createTextNode('|'));
        const el = document.createElement('span');
        el.className = 'nanachi-linker-time';
        el.setAttribute('role', 'button');
        el.textContent = t;
        el.nlTime = i; 
        el.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation(); 
                        onPlay(t, false);
        });
        wrap.appendChild(el);
    });
    wrap.appendChild(document.createTextNode(')'));
    return wrap;
}
class NanachiLinkWidget extends WidgetType {
    constructor(keyword, times, plugin, from = -1, to = -1) {
        super();
        this.keyword = keyword;
        this.times = times;
        this.plugin = plugin;
        this.from = from; 
        this.to = to;
    }
    eq(other) {
        return (
            other.keyword === this.keyword &&
            other.times.join() === this.times.join() &&
                        other.from === this.from &&
            other.to === this.to
        );
    }
    toDOM() {
        return buildLinkDom(
            this.keyword,
            this.times,
            (t, isKeywordClick) => this.plugin.playVideo(this.keyword, t, isKeywordClick),
            (timeIndex) => this.plugin.rememberLink(this.from, this.to, timeIndex)
        );
    }
}
const BLANK_REST = /^[ \t]*$/;
const lineEndAt = (text, i) => {
    const nl = text.indexOf('\n', i);
    return nl < 0 ? text.length : nl;
};
function fenceAt(text, start, stop) {
    let from = start;
    while (from < stop && from - start < 3 && text[from] === ' ') from++;
    const ch = text[from];
    if (ch !== '`' && ch !== '~') return null;
    let end = from;
    while (end < stop && text[end] === ch) end++;
    return end - from >= 3 ? { ch, len: end - from, from } : null;
}
function fenceEnd(text, from, fence) {
    const n = text.length;
    for (let i = from; i < n; ) {
        const stop = lineEndAt(text, i);
        const close = fenceAt(text, i, stop);
        if (
            close &&
            close.ch === fence.ch &&
            close.len >= fence.len &&
            BLANK_REST.test(text.slice(close.from + close.len, stop))
        ) {
            return stop;
        }
        i = stop + 1;
    }
    return n;
}
function findBacktickRun(text, from, len) {
    const n = text.length;
    for (let i = from; i < n; ) {
        if (text[i] !== '`') {
            if (text[i] === '\n' && BLANK_REST.test(text.slice(i + 1, lineEndAt(text, i + 1)))) {
                return -1;
            }
            i++;
            continue;
        }
        let end = i;
        while (end < n && text[end] === '`') end++;
        if (end - i === len) return i;
        i = end;
    }
    return -1;
}
function scanInline(text, from, stop, out) {
    let i = from;
    while (i < stop) {
        if (text[i] === '`') {
            let len = 0;
            while (text[i + len] === '`') len++;
            const close = findBacktickRun(text, i + len, len);
            if (close < 0) {
                i += len; 
                continue;
            }
            out.push({ from: i, to: close + len });
            i = close + len;
            continue;
        }
        if (text[i] === '%' && text[i + 1] === '%') {
                        const close = text.indexOf('%%', i + 2);
            const to = close < 0 ? text.length : close + 2;
            out.push({ from: i, to });
            i = to;
            continue;
        }
        i++;
    }
    return i;
}
function findBlocked(text) {
    const out = [];
    const n = text.length;
    for (let i = 0; i < n; ) {
        const stop = lineEndAt(text, i);
                if (i === 0 || text[i - 1] === '\n') {
            const fence = fenceAt(text, i, stop);
            if (fence) {
                const end = fenceEnd(text, stop + 1, fence);
                out.push({ from: i, to: end });
                i = end;
                continue;
            }
        }
        const next = scanInline(text, i, stop, out);
        i = next > stop ? next : stop + 1; 
    }
    return out;
}
function scanTextLinks(text) {
        if (!text.includes('{@')) return [];
    const blocked = findBlocked(text);
    const out = [];
    const re = createLinkRegex();
    let b = 0;
    for (let m; (m = re.exec(text)); ) {
        const to = m.index + m[0].length;
                while (b < blocked.length && blocked[b].to <= m.index) b++;
        if (b < blocked.length && blocked[b].from < to) continue; 
        out.push({ from: m.index, to, keyword: m[1], times: splitTimes(m[2]) });
    }
    return out;
}
const scanLinks = (state) => scanTextLinks(state.doc.toString());
const touches = (link, sel) => sel.from <= link.to && sel.to >= link.from;
const touchesAny = (links, sel) => links.some((l) => touches(l, sel));
const sameRange = (link, hint) => link.from === hint.from && link.to === hint.to;
function relocateLink(links, link) {
    const want = link.times.join('|');
    const same = links.filter((l) => l.keyword === link.keyword && l.times.join('|') === want);
    if (same.length === 0) return null;
    if (same.length === 1) return same[0];
    let best = null;
    let bestD = Infinity;
    let tie = false;
    for (const l of same) {
        const d = Math.abs(l.from - link.from);
        if (d < bestD) {
            best = l;
            bestD = d;
            tie = false;
        } else if (d === bestD) {
            tie = true;
        }
    }
    return tie ? null : best;
}
function timeRangesAt(from, keyword, times) {
    let at = from + 2 + keyword.length;
    return times.map((t) => {
        at += 1; 
        const range = { from: at, to: at + t.length };
        at += t.length;
        return range;
    });
}
const timeIndexAt = (ranges, sel) => ranges.findIndex((r) => sel.from < r.to && sel.to >= r.from);
const linkTextWithoutTime = (link, index) => {
    const times = link.times.filter((_, i) => i !== index);
    return times.length ? `{@${link.keyword}&${times.join('|')}}` : `{@${link.keyword}}`;
};
const linkTextWithTime = (link, time) => {
    const times = [...link.times, time].sort(
        (a, b) => parseTimeToSeconds(a) - parseTimeToSeconds(b)
    );
    return `{@${link.keyword}&${times.join('|')}}`;
};
function buildDecorations(links, sel, plugin) {
    const builder = new RangeSetBuilder();
    for (const l of links) {
        if (touches(l, sel)) continue; 
        builder.add(
            l.from,
            l.to,
            Decoration.replace({
                widget: new NanachiLinkWidget(l.keyword, l.times, plugin, l.from, l.to),
            })
        );
    }
    return builder.finish();
}
const API_VERSION = 1;
let apiSeq = 0;
function buildRequest(method, params) {
    const req = { version: API_VERSION, id: 'nl-' + Date.now().toString(36) + '-' + ++apiSeq, method };
    if (params) req.params = params;
    return req;
}
function parseApiOutput(stdout, exitCode, wantId) {
    const lines = String(stdout).split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length !== 1) {
        return { ok: false, code: 'protocol_error', message: '响应行数 ' + lines.length };
    }
    let reply = null;
    try {
        reply = JSON.parse(lines[0]);
    } catch (err) {
        return { ok: false, code: 'protocol_error', message: String(err && err.message) };
    }
    if (!reply || typeof reply !== 'object') {
        return { ok: false, code: 'protocol_error', message: '响应不是对象' };
    }
    if (reply.id !== wantId) {
        return { ok: false, code: 'protocol_error', message: 'id 不匹配' };
    }
    if (reply.error) {
        return {
            ok: false,
            code: reply.error.code || 'unknown_error',
            message: reply.error.message || '',
        };
    }
    if (exitCode !== 0 || reply.result === undefined) {
        return { ok: false, code: 'protocol_error', message: '退出码 ' + exitCode + ' 或缺少 result' };
    }
    return { ok: true, result: reply.result };
}
function callPlayer(exe, method, params, timeoutMs) {
    return new Promise((resolve) => {
        const req = buildRequest(method, params);
        let out = '';
        let settled = false;
        let timer = null;
        const done = (r) => {
            if (settled) return;
            settled = true;
            if (timer !== null) window.clearTimeout(timer);
            resolve(r);
        };
        let child = null;
        try {
            child = spawn(exe, ['--api-call'], {
                windowsHide: true,
                cwd: os.tmpdir(),
                stdio: ['pipe', 'pipe', 'ignore'],
            });
        } catch (err) {
            resolve({ ok: false, code: 'engine_unavailable', message: String(err && err.message) });
            return;
        }
        timer = window.setTimeout(() => {
            try {
                child.kill();
            } catch {
                            }
                        done({ ok: false, code: 'client_timeout', message: method + ' 超过 ' + timeoutMs + 'ms' });
        }, timeoutMs);
        child.stdout.on('data', (c) => (out += c));
        child.on('error', (err) =>
            done({ ok: false, code: 'engine_unavailable', message: String(err && err.message) })
        );
        child.on('close', (code) => done(parseApiOutput(out, code, req.id)));
        try {
            child.stdin.write(JSON.stringify(req) + '\n');
            child.stdin.end();
        } catch (err) {
            done({ ok: false, code: 'engine_unavailable', message: String(err && err.message) });
        }
    });
}
function apiErrorText(r) {
    switch (r.code) {
        case 'window_not_found':
            return NO_PLAYER_MESSAGE;
        case 'window_ambiguous':
            return WINDOW_AMBIGUOUS_MESSAGE;
        case 'stale_session':
        case 'superseded':
            return STALE_MESSAGE;
        case 'position_out_of_range':
            return DURATION_EXCEEDED_MESSAGE;
        case 'client_timeout':
            return CLIENT_TIMEOUT_MESSAGE;
        case 'timeout':
            return TIMEOUT_MESSAGE;
        case 'engine_unavailable':
            return ENGINE_MESSAGE;
        case 'unknown_method':
        case 'unsupported_version':
            return OLD_PLAYER_MESSAGE;
        case 'no_video_frame':
        case 'capture_failed':
            return SNAP_NO_IMAGE_MESSAGE;
        case 'file_unavailable':
        case 'media_unreadable':
            return '视频文件打不开或解不出来';
        case 'protocol_error':
            return PROTOCOL_MESSAGE;
        case 'busy':
            return '播放器正忙，请稍后再试';
        default:
            return (r.message || '播放器返回错误') + '（' + r.code + '）';
    }
}
function playbackOf(state) {
    if (!state || !state.path) return null;
    return {
        windowId: state.window_id || '',
        sessionId: state.session_id || '',
        path: state.path,
        seconds: typeof state.position_seconds === 'number' ? state.position_seconds : null,
    };
}
function clampQuality(v) {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n <= 0) return DEFAULT_SETTINGS.snapshotQuality;
    return Math.min(100, Math.max(SNAP_QUALITY_MIN, n));
}
function snapshotFileName(keyword, seconds, ext) {
    return `${snapShortName(keyword)}-${formatTime(seconds)}${ext}`.replace(SNAP_NAME_BAD, '-');
}
function cleanFolderPath(v) {
    const trimmed = String(v ?? '').trim();
    if (!trimmed) return '';
    return normalizePath(trimmed)
        .replace(/^(\.\.\/)+/, '')
        .replace(/^\/+|\/+$/g, '');
}
function normalizePathInput(v) {
    const trimmed = String(v ?? '').trim();
    return trimmed ? path.normalize(trimmed) : '';
}
const cursorRange = (editor) => ({
    from: editor.posToOffset(editor.getCursor('from')),
    to: editor.posToOffset(editor.getCursor('to')),
});
const cursorOffset = (editor) => editor.posToOffset(editor.getCursor());
const CLI_SPEC = [
    'Nanachi Linker 链接语法（写在笔记正文里；链接本身是纯文本，插件不在也没有副作用）',
    '  {@关键词}                 播放文件名「包含」关键词的视频',
    '  {@关键词&07:23}           从 07:23 开始播',
    '  {@关键词&07:23|12:00}     两个时间点，各自可点',
    '关键词是包含匹配，不能含 { } & | 或换行；时间支持 mm:ss 与 h:mm:ss。',
    '查询：obsidian nanachi-linker:links path=<笔记路径> format=json',
].join('\n');
async function describeLinks(text, resolve) {
    const out = [];
    for (const l of scanTextLinks(text)) {
        const r = await resolve(l.keyword);
        out.push({
            raw: text.slice(l.from, l.to),
            start: l.from,
            end: l.to,
            keyword: l.keyword,
            times: l.times.map((t) => ({ time: t, seconds: parseTimeToSeconds(t) })),
            videoPath: r && r.path ? r.path : null,
            ...(r && r.candidates ? { candidates: r.candidates } : {}),
        });
    }
    return out;
}
class NanachiLinkerPlugin extends Plugin {
        get playerPath() {
        return this.settings.playerPath || 'nanachi-player.exe';
    }
    async onload() {
        await this.loadSettings();
        this.addSettingTab(new NanachiLinkerSettingTab(this.app, this));
                if (typeof this.registerCliHandler === 'function') {
            this.registerCliHandler(
                'nanachi-linker:links',
                'List video links ({@keyword&time}) in a note and resolve each one to its local video file — Nanachi Linker',
                {
                    path: {
                        value: '<note path>',
                        description: 'Note path inside the vault; defaults to the active note',
                    },
                    format: {
                        value: 'json|text',
                        description: 'Output format (default: json)',
                    },
                    spec: {
                        description: 'Print the link syntax instead of listing links',
                    },
                },
                (params) => this.cliLinks(params)
            );
        }
                const plugin = this;
                this.registerEditorExtension(
            ViewPlugin.fromClass(
                class {
                    constructor(view) {
                        this.refresh(view); 
                    }
                    update(u) {
                        const was = u.startState.field(editorLivePreviewField, false);
                        const now = u.state.field(editorLivePreviewField, false);
                        if (u.docChanged || was !== now) {
                            this.refresh(u.view);
                        } else if (
                            u.selectionSet &&
                            (touchesAny(this.links, u.state.selection.main) ||
                                touchesAny(this.links, this.sel))
                        ) {
                            this.refresh(u.view);
                        }
                    }
                    refresh(view) {
                        const { state } = view;
                        this.links = scanLinks(state);
                        this.sel = state.selection.main;
                        this.decorations = state.field(editorLivePreviewField, false)
                            ? buildDecorations(this.links, this.sel, plugin)
                            : Decoration.none;
                    }
                },
                { decorations: (v) => v.decorations }
            )
        );
                this.registerMarkdownPostProcessor((el) => {
            if (el.textContent.includes('{@')) this.renderLinks(el);
        });
                this.registerEvent(
            this.app.workspace.on('editor-menu', (menu, editor, info) =>
                this.buildEditorMenu(menu, editor, info)
            )
        );
        this.registerDomEvent(
            document,
            'contextmenu',
            (e) => {
                                                if (this.linkHint && !e.target.closest('.nanachi-linker-link')) this.linkHint = null;
            },
            true
        );
    }
            renderLinks(root) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                                return node.nodeValue.includes('{@') &&
                    !node.parentElement.closest(SKIP_SELECTOR)
                    ? NodeFilter.FILTER_ACCEPT
                    : NodeFilter.FILTER_REJECT;
            },
        });
                const nodes = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
        for (const node of nodes) this.replaceNode(node);
    }
    replaceNode(node) {
        const text = node.nodeValue;
        const re = createLinkRegex();
        let frag = null;
        let last = 0;
        let m;
        while ((m = re.exec(text)) !== null) {
            frag ||= document.createDocumentFragment();
            if (m.index > last) {
                frag.appendChild(document.createTextNode(text.slice(last, m.index)));
            }
            const keyword = m[1];
            frag.appendChild(
                buildLinkDom(keyword, splitTimes(m[2]), (t, isKeywordClick) =>
                    this.playVideo(keyword, t, isKeywordClick)
                )
            );
            last = m.index + m[0].length;
        }
                if (!frag) return;
        if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
        node.parentNode.replaceChild(frag, node);
    }
        async playerPathExists() {
        const exe = this.playerPath;
        return !/[\\/]/.test(exe) || (await fileExists(exe));
    }
    async resolveVideoFile(keyword, { missMessage, ambiguousTail, requirePlayer = true }) {
        const dir = this.settings.videoDirectory;
        if (!dir) {
            notice('请先在设置里填写「视频文件目录」');
            return null;
        }
                const { dirOk, hits } = await this.findVideoFiles(dir, keyword);
        if (!dirOk) {
            notice(`视频目录不存在或无法读取 → ${dir}`);
            return null;
        }
        if (requirePlayer && !(await this.playerPathExists())) {
            notice(`找不到 nanachi player → ${this.playerPath}`);
            return null;
        }
                if (!hits.length) {
            notice(missMessage);
            return null;
        }
        if (hits.length > 1) {
            this.notifyAmbiguous(keyword, hits, ambiguousTail);
            return null;
        }
        return hits[0];
    }
            async api(method, params, timeoutMs = TIMING.quickMs) {
        return callPlayer(this.playerPath, method, params, timeoutMs);
    }
        noticeApiError(r) {
        notice(apiErrorText(r));
        return null;
    }
        async currentPlayback() {
        this.lastWindowChoices = null;
        this.lastActiveEmpty = false;
        const r = await this.api('window.list', undefined, TIMING.quickMs);
        if (!r.ok) {
            this.lastApiError = r;
            return null;
        }
        this.lastApiError = null;
        const result = r.result || {};
        const windows = result.windows || [];
        if (windows.length === 0) return null;
                const activeId = result.last_active_window_id;
        if (activeId) {
            const entry = windows.find((w) => w.window_id === activeId);
            if (entry) {
                const playing = playbackOf(entry);
                if (!playing) {
                    this.lastActiveEmpty = true; 
                    return null;
                }
                const filled = await this.fillPosition(playing);
                if (filled.seconds === null) {
                    this.lastActiveEmpty = true; 
                    return null;
                }
                return filled;
            }
                    }
                if (windows.length === 1) {
            const only = playbackOf(windows[0]);
            if (!only) {
                this.lastActiveEmpty = true;
                return null;
            }
            const filled = await this.fillPosition(only);
            if (filled.seconds === null) {
                this.lastActiveEmpty = true;
                return null;
            }
            return filled;
        }
        this.lastWindowChoices = windows.map(playbackOf).filter(Boolean);
        return null;
    }
        async fillPosition(entry) {
        if (entry.seconds !== null) return entry;
        const params = { window_id: entry.windowId };
        if (entry.sessionId) params.session_id = entry.sessionId;
        const r = await this.api('state.get', params, TIMING.quickMs);
        return r.ok ? playbackOf(r.result) || entry : entry;
    }
        async playbackForFile(file) {
        const r = await this.api('state.get', { path: file }, TIMING.quickMs);
        this.lastApiError = r.ok ? null : r;
        return r.ok ? playbackOf(r.result) : null;
    }
        async playVideo(keyword, time, isKeywordClick = false) {
        const file = await this.resolveVideoFile(keyword, {
            missMessage: `未找到文件名包含「${keyword}」的视频`,
        });
        if (!file) return;
                const seconds = isKeywordClick ? null : parseTimeToSeconds(time);
                const params = { path: file };
        if (seconds !== null) params.start_seconds = seconds;
        const r = await this.api('media.open', params, TIMING.openMs);
        if (!r.ok) return this.noticeApiError(r);
        const name = path.basename(file);
        if (r.result.reused) {
            notice(
                seconds === null
                    ? `⏩ 已在「${name}」中播放`
                    : `⏩ 已在「${name}」中跳到 ${time}`
            );
        } else {
            notice(seconds === null ? `▶ ${name}` : `▶ ${name} @ ${time}`);
        }
    }
        notifyAmbiguous(keyword, hits, tail = '未播放') {
        const frag = document.createDocumentFragment();
                const line = (text, cls) => {
            const el = frag.appendChild(document.createElement('div'));
            if (cls) el.className = cls;
            el.textContent = text;
            return el;
        };
        line(`${NOTICE_PREFIX}「${keyword}」命中 ${hits.length} 个视频，${tail}`);
        const list = line('', 'nanachi-linker-notice-list');
                for (const p of hits) list.appendChild(document.createElement('div')).textContent = path.basename(p);
        line('把链接里的关键词写得更精确，即可只命中其中一个', 'nanachi-linker-notice-tip');
        new Notice(frag, 0);
    }
        buildEditorMenu(menu, editor, info) {
        const hint = this.linkHint;
                const file = info?.file ?? null;
        menu.addItem((item) => {
            item.setTitle('Nanachi Linker').setIcon('play');
                        const sub = item.setSubmenu?.() ?? menu;
            sub.addItem((i) =>
                i.setTitle('插入视频').setIcon(FILM_ICON).onClick(() => this.insertVideo(editor, hint))
            );
            sub.addItem((i) =>
                i.setTitle('插入时间节点')
                    .setIcon(CLOCK_ICON)
                    .onClick(() => this.insertTimeNode(editor, hint))
            );
            sub.addItem((i) =>
                i.setTitle('删除链接或时间节点')
                    .setIcon(SCISSORS_ICON)
                    .onClick(() => this.deleteLinkOrTime(editor, hint))
            );
            sub.addItem((i) =>
                i.setTitle('插入截图')
                    .setIcon(CAMERA_ICON)
                    .onClick(() => this.captureFrame(editor, hint, file))
            );
            sub.addItem((i) =>
                i.setTitle('在系统资源管理器中显示')
                    .setIcon(FOLDER_ICON)
                    .onClick(() => this.revealInExplorer(editor, hint))
            );
        });
    }
        rememberLink(from, to, timeIndex) {
        this.linkHint = { from, to, timeIndex };
    }
        async playingOrNotify() {
        const playing = await this.currentPlayback();
        if (playing) return playing;
        if (this.lastActiveEmpty) {
            this.lastActiveEmpty = false;
            notice(ACTIVATE_WINDOW_MESSAGE);
            return null;
        }
        if (this.lastWindowChoices) {
            const count = this.lastWindowChoices.length;
            const names = this.lastWindowChoices.map((w) => `《${keywordOf(w.path)}》`).join('、');
            this.lastWindowChoices = null;
            notice(`有 ${count} 个窗口在播（${names}），请先关掉不用的那个再试`);
            return null;
        }
        const err = this.lastApiError;
        this.lastApiError = null;
        notice(err ? apiErrorText(err) : NO_PLAYER_MESSAGE);
        return null;
    }
    resolveTarget(editor, hint) {
        const links = scanTextLinks(editor.getValue());
                                if (hint) {
            const at = links.find((l) => sameRange(l, hint));
            if (at) return { link: at, timeIndex: hint.timeIndex, fromHint: true };
        }
                const sel = cursorRange(editor);
        const link = links.find((l) => touches(l, sel));
        if (!link) return null;
                const ranges = timeRangesAt(link.from, link.keyword, link.times);
        return { link, timeIndex: timeIndexAt(ranges, sel), fromHint: false };
    }
        cursorInsideLink(editor, link) {
        const sel = cursorRange(editor);
        return link.from < sel.to && sel.from < link.to;
    }
        resolveLink(editor, hint) {
        const target = this.resolveTarget(editor, hint);
        return target ? target.link : null;
    }
        insertBlockedByLink(editor, hint) {
        const links = scanTextLinks(editor.getValue());
        if (hint && links.some((l) => sameRange(l, hint))) return true;
        const at = cursorOffset(editor);
        return links.some((l) => l.from < at && at < l.to);
    }
            async insertVideo(editor, hint) {
        if (this.insertBlockedByLink(editor, hint)) {
            return notice(LINK_EXISTS_MESSAGE);
        }
        const playing = await this.playingOrNotify();
        if (!playing) return;
        const name = keywordOf(playing.path);
        if (KEYWORD_BAD.test(name)) return this.notifyBadKeyword(playing.path);
        this.insertText(editor, `{@${name}}`);
    }
        async insertTimeNode(editor, hint) {
        const link = this.resolveLink(editor, hint);
        let playing = null;
        if (link) {
            const linkedFile = await this.resolveVideoFile(link.keyword, {
                missMessage: `未找到文件名包含「${link.keyword}」的视频`,
                ambiguousTail: '未插入时间节点',
            });
            if (!linkedFile) return;
            playing = await this.playbackForFile(linkedFile);
                        if (!playing) {
                const err = this.lastApiError;
                this.lastApiError = null;
                const name = path.basename(linkedFile);
                if (!err || err.code === 'window_not_found') {
                    return notice(`《${name}》现在没在播，先在播放器里打开它再右键`);
                }
                return notice(apiErrorText(err));
            }
        } else {
            playing = await this.playingOrNotify();
            if (!playing) return;
        }
        if (playing.seconds === null) {
            return notice(NO_PLAYER_MESSAGE);
        }
        const name = keywordOf(playing.path);
        const time = formatTime(playing.seconds);
        if (link) {
            if (!name.includes(link.keyword)) {
                return notice('该链接与 nanachi player 正在播放的视频名称不匹配！');
            }
                        const fresh = relocateLink(scanTextLinks(editor.getValue()), link);
            if (!fresh) return notice('链接已变化，请重试', PLAY_NOTICE_MS);
            if (fresh.times.includes(time)) {
                return notice(`这条链接里已经有「${time}」了`, PLAY_NOTICE_MS);
            }
            this.replaceRange(editor, fresh.from, fresh.to, linkTextWithTime(fresh, time));
            return;
        }
        if (KEYWORD_BAD.test(name)) return this.notifyBadKeyword(playing.path);
        this.insertText(editor, `{@${name}&${time}}`);
    }
    insertText(editor, text) {
        const at = cursorOffset(editor);
        this.replaceRange(editor, at, at, text);
    }
        replaceRange(editor, from, to, text) {
        editor.replaceRange(text, editor.offsetToPos(from), editor.offsetToPos(to));
        editor.setCursor(editor.offsetToPos(from + text.length));
    }
        deleteLinkOrTime(editor, hint) {
                const miss = () => notice(DELETE_HINT_MESSAGE);
        const target = this.resolveTarget(editor, hint);
        if (!target) return miss();
                if (!target.fromHint && !this.cursorInsideLink(editor, target.link)) return miss();
        const { link, timeIndex } = target;
        const text = timeIndex >= 0 ? linkTextWithoutTime(link, timeIndex) : ''; 
                editor.setCursor(editor.offsetToPos(link.to));
        this.replaceRange(editor, link.from, link.to, text);
    }
        notifyBadKeyword(file) {
        notice(
            '视频名里有 { } & | 之类的保留字符，没法写成链接 → ' +
                path.basename(file)
        );
    }
        async revealInExplorer(editor, hint) {
        const target = this.resolveTarget(editor, hint);
        if (!target) return notice('请在视频链接上右键选择该命令！');
                const file = await this.resolveVideoFile(target.link.keyword, {
            missMessage: '指定目录下未匹配到相关视频！',
            ambiguousTail: '未打开文件夹',
            requirePlayer: false,
        });
        if (!file) return;
        this.revealFile(file);
    }
        revealFile(file) {
                        const win = Platform.isWin;
        const [cmd, args] = win
            ? ['explorer.exe', [`/select,"${file}"`]]
            : Platform.isMacOS
              ? ['open', ['-R', file]]
              : ['xdg-open', [path.dirname(file)]];
        const child = spawn(cmd, args, {
            windowsHide: false,
            detached: true,
            stdio: 'ignore',
                        windowsVerbatimArguments: win,
        });
                child.on('error', () => notice('打开系统文件管理器失败'));
        child.unref();
    }
                async captureFrame(editor, hint, file = null) {
        const target = this.resolveTarget(editor, hint);
        const link = target ? target.link : null;
        try {
            let media = null;
            if (target && target.timeIndex < 0) {
                const resolved = await this.resolveVideoFile(link.keyword, {
                    missMessage: `未找到文件名包含「${link.keyword}」的视频`,
                    ambiguousTail: '未截图',
                });
                if (!resolved) return;
                const playing = await this.playbackForFile(resolved);
                if (!playing || playing.seconds === null) return notice(SNAP_TIME_ONLY_MESSAGE);
                media = { path: resolved, seconds: playing.seconds };
            } else if (target) {
                const resolved = await this.resolveVideoFile(link.keyword, {
                    missMessage: `未找到文件名包含「${link.keyword}」的视频`,
                    ambiguousTail: '未截图',
                });
                if (!resolved) return;
                media = { path: resolved, seconds: parseTimeToSeconds(link.times[target.timeIndex]) };
            } else {
                                const playing = await this.playingOrNotify();
                if (!playing) return;
                media = { path: playing.path, seconds: playing.seconds };
            }
                        const bytes = await this.captureAt(media.path, media.seconds);
            if (!bytes) return;
            const markdown = await this.writeSnapshot(bytes, keywordOf(media.path), media.seconds, file);
            if (!markdown) return; 
                        this.insertSnapshotLink(editor, markdown, link);
        } catch (err) {
                        console.error('[Nanachi Linker] 截图写盘失败：', err);
            notice(SNAP_SAVE_FAILED_MESSAGE);
        }
    }
        async captureAt(file, seconds) {
        const params = {
            path: file,
            position_seconds: Math.max(0, Number(seconds) || 0),
            format: SNAP_API_FORMAT,
            jpeg_quality: clampQuality(this.settings.snapshotQuality),
        };
        const pixels = SNAP_PX_TARGET[this.settings.snapshotResolution] || 0;
        if (pixels) params.max_pixels = pixels;
        if (this.settings.snapshotSubtitle === false) params.subtitle_visible = false;
        const r = await this.api('video.capture_at', params, TIMING.captureMs);
        if (!r.ok) return this.noticeApiError(r);
        try {
            return await fs.promises.readFile(r.result.path);
        } catch (err) {
            console.error('[Nanachi Linker] 读截图失败：', err);
            notice(SNAP_NO_IMAGE_MESSAGE);
            return null;
        }
    }
    async writeSnapshot(bytes, keyword, seconds, sourceFile = null) {
        const fm = this.app.fileManager;
        const note = sourceFile || this.app.workspace.getActiveFile();
        const sourcePath = note ? note.path : '';
        const name = snapshotFileName(keyword, seconds, '.' + SNAP_FORMAT);
        const folder = this.settings.snapshotFolder;
        if (folder) {
                        if (!(this.app.vault.getAbstractFileByPath(normalizePath(folder)) instanceof TFolder)) {
                notice(`${SNAP_FOLDER_MISSING_MESSAGE} → ${folder}`);
                                return null;
            }
        }
                let file = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 5 && !file; attempt++) {
            const dest = folder
                ? this.availablePathIn(folder, name)
                : await fm.getAvailablePathForAttachment(name, sourcePath);
            try {
                file = await this.app.vault.createBinary(dest, bytes);
            } catch (err) {
                lastErr = err;
            }
        }
        if (!file) throw lastErr;
        return `!${fm.generateMarkdownLink(file, sourcePath)}`;
    }
        availablePathIn(folder, name) {
        const dot = name.lastIndexOf('.');
        const stem = name.slice(0, dot);
        const ext = name.slice(dot);
        for (let i = 0; i < 1000; i++) {
            const candidate = normalizePath(`${folder}/${i ? `${stem} ${i}` : stem}${ext}`);
            if (!this.app.vault.getAbstractFileByPath(candidate)) return candidate;
        }
        return normalizePath(`${folder}/${stem} ${Date.now()}${ext}`);
    }
        insertSnapshotLink(editor, markdown, link) {
        if (link) {
                        const fresh = relocateLink(scanTextLinks(editor.getValue()), link);
            if (!fresh) {
                notice('链接已变化，截图没有插入（附件已保存）', PLAY_NOTICE_MS);
                return;
            }
                        const line = editor.offsetToPos(fresh.to).line;
            const end = editor.posToOffset({ line, ch: editor.getLine(line).length });
            this.replaceRange(editor, end, end, '\n' + markdown);
            return;
        }
        const at = cursorOffset(editor);
        const inside = scanTextLinks(editor.getValue()).find((l) => l.from < at && at < l.to);
        const target = inside ? inside.to : at;
        this.replaceRange(editor, target, target, markdown);
    }
            async findVideoFiles(dir, keyword) {
                const exts = new Set(this.settings.videoExtensions);
        const hits = [];
        const stack = [dir];
        let rootOk = false;
        while (stack.length) {
            const current = stack.pop();
            let entries;
            try {
                entries = await fs.promises.readdir(current, { withFileTypes: true });
            } catch {
                continue; 
            }
            if (current === dir) rootOk = true;
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    stack.push(path.join(current, entry.name));
                    continue;
                }
                const dot = entry.name.lastIndexOf('.');
                if (dot < 0) continue;
                if (!exts.has(entry.name.slice(dot).toLowerCase())) continue;
                if (entry.name.slice(0, dot).includes(keyword)) {
                                        hits.push(path.join(current, entry.name));
                }
            }
        }
                if (hits.length > 1) hits.sort();
        return { dirOk: rootOk, hits };
    }
            async cliLinks(params) {
        if (params.spec === 'true') return CLI_SPEC;
        const file = this.cliTargetFile(params.path);
        if (!file) {
            return JSON.stringify(
                {
                    error: params.path
                        ? `仓库里没有这个笔记：${params.path}`
                        : '没有活动笔记，请用 path=<笔记路径>',
                },
                null,
                2
            );
        }
        let text;
        try {
            text = await this.app.vault.read(file);
        } catch (err) {
            return JSON.stringify({ error: `读不到这个笔记：${String(err && err.message)}` }, null, 2);
        }
        const dir = this.settings.videoDirectory;
        const cache = new Map();
        const links = await describeLinks(text, async (keyword) => {
            if (!dir) return null;
            if (!cache.has(keyword)) {
                const { hits } = await this.findVideoFiles(dir, keyword);
                cache.set(keyword, hits);
            }
            const hits = cache.get(keyword);
            if (hits.length === 1) return { path: hits[0] };
            if (hits.length > 1) return { candidates: hits };
            return null;
        });
        if (String(params.format || 'json').toLowerCase() === 'text') {
            if (!links.length) return `${file.path}：没有视频链接`;
            const lines = [`${file.path}（${links.length} 条）`];
            for (const l of links) {
                const at = l.times.length ? ' @ ' + l.times.map((t) => t.time).join(' / ') : '';
                const where = l.videoPath
                    ? l.videoPath
                    : l.candidates
                      ? `命中 ${l.candidates.length} 个：${l.candidates.join(' | ')}`
                      : '未找到文件';
                lines.push(`  ${l.keyword}${at} → ${where}`);
            }
            return lines.join('\n');
        }
        const payload = {
            note: file.path,
            videoDirectory: dir || null,
            linkCount: links.length,
            links,
        };
                if (!dir) payload.warning = '未设置「视频文件目录」，只返回链接结构，未解析文件';
        return JSON.stringify(payload, null, 2);
    }
        cliTargetFile(p) {
        if (!p) return this.app.workspace.getActiveFile();
        const f = this.app.vault.getAbstractFileByPath(normalizePath(p));
        return f instanceof TFile ? f : null;
    }
        async loadSettings() {
        const s = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
                for (const key of ['videoDirectory', 'playerPath', 'snapshotFolder']) {
            s[key] = String(s[key] ?? '');
        }
                for (const key of ['videoDirectory', 'playerPath']) {
            s[key] = normalizePathInput(s[key]);
        }
        s.videoExtensions = Array.isArray(s.videoExtensions)
            ? normalizeExtensions(s.videoExtensions)
            : [...DEFAULT_SETTINGS.videoExtensions];
                s.snapshotSubtitle = s.snapshotSubtitle !== false;
                if (!Object.prototype.hasOwnProperty.call(SNAP_PX_TARGET, s.snapshotResolution)) {
            s.snapshotResolution = DEFAULT_SETTINGS.snapshotResolution;
        }
                s.snapshotFolder = cleanFolderPath(s.snapshotFolder);
                s.snapshotQuality = clampQuality(s.snapshotQuality);
        this.settings = s;
    }
    async saveSettings() {
        await this.saveData(this.settings);
    }
}
function attachFolderSuggest(appRef, inputEl, onPick) {
        if (typeof AbstractInputSuggest !== 'function') return;
    return new (class extends AbstractInputSuggest {
        getSuggestions(query) {
            const q = query.trim().toLowerCase();
            return appRef.vault
                .getAllLoadedFiles()
                .filter(
                    (f) =>
                        f instanceof TFolder &&
                        f.path !== '/' &&
                        (!q || f.path.toLowerCase().includes(q))
                )
                .map((f) => f.path)
                .sort()
                .slice(0, 50);
        }
        renderSuggestion(path, el) {
            el.setText(path);
        }
        selectSuggestion(path) {
            onPick(path);
            this.close();
        }
    })(appRef, inputEl);
}
class NanachiLinkerSettingTab extends PluginSettingTab {
    display() {
        const { containerEl } = this;
        const settings = this.plugin.settings;
        containerEl.empty();
                        const field = (parent, name, desc, placeholder, value, save, normalize = null) =>
            new Setting(parent)
                .setName(name)
                .setDesc(desc)
                .addText((text) => {
                    text.setPlaceholder(placeholder)
                        .setValue(value)
                        .onChange(async (v) => {
                            save(v);
                            await this.plugin.saveSettings();
                        });
                    if (normalize) {
                        text.inputEl.addEventListener('blur', async () => {
                            const fixed = normalize(text.inputEl.value);
                            if (fixed !== text.inputEl.value) text.setValue(fixed);
                            save(fixed);
                            await this.plugin.saveSettings();
                        });
                    }
                    return text;
                });
                const dropdown = (parent, name, desc, options, value, save) =>
            new Setting(parent)
                .setName(name)
                .setDesc(desc)
                .addDropdown((dd) =>
                    dd.addOptions(options)
                        .setValue(value)
                        .onChange(async (v) => {
                            save(v);
                            await this.plugin.saveSettings();
                        })
                );
        field(
            containerEl,
            '视频文件目录',
            '视频放在哪个文件夹。填绝对路径，它下面的子文件夹会自动一起搜索。',
            '例如：D:\\Videos\\Trading',
            settings.videoDirectory,
            (v) => (settings.videoDirectory = v.trim()),
            normalizePathInput 
        );
        field(
            containerEl,
            'nanachi player 路径',
            '播放器在哪。已加入 PATH 的可以只写 nanachi-player.exe；便携版填完整路径。',
            'nanachi-player.exe',
            settings.playerPath,
            (v) => (settings.playerPath = v.trim()),
            normalizePathInput 
        );
        field(
            containerEl,
            '视频扩展名',
            '哪些文件算视频。逗号分隔，一般不用改。',
            '.mp4,.mkv,.avi',
            settings.videoExtensions.join(','),
            (v) => (settings.videoExtensions = normalizeExtensions(v.split(',')))
        );
        new Setting(containerEl).setName('插入视频截图').setHeading();
        dropdown(
            containerEl,
            '截图分辨率＞2K时缩放操作(2560x1440)',
            '视频太大时先缩小再截图，省地方。本来就小的视频保持原样，绝不会被放大。',
            SNAP_RESOLUTION_OPTIONS,
            settings.snapshotResolution,
            (v) => (settings.snapshotResolution = v)
        );
                const qualitySetting = new Setting(containerEl)
            .setName('截图质量')
            .setDesc(
                `20~100，数值越大越清晰、图片也越大。默认 ${DEFAULT_SETTINGS.snapshotQuality}，` +
                    '右侧按钮可一键恢复。'
            );
                let qualitySlider = null;
        qualitySetting.addSlider((slider) => {
            qualitySlider = slider;
            slider
                .setLimits(SNAP_QUALITY_MIN, 100, 1)
                .setValue(clampQuality(settings.snapshotQuality))
                .setDynamicTooltip()
                .onChange(async (v) => {
                    settings.snapshotQuality = clampQuality(v);
                    await this.plugin.saveSettings();
                });
        });
        qualitySetting.addExtraButton((btn) =>
            btn
                .setIcon('rotate-ccw')
                .setTooltip(`重置为默认值 ${DEFAULT_SETTINGS.snapshotQuality}`)
                .onClick(async () => {
                    settings.snapshotQuality = DEFAULT_SETTINGS.snapshotQuality;
                    await this.plugin.saveSettings();
                    qualitySlider?.setValue(DEFAULT_SETTINGS.snapshotQuality);
                })
        );
                dropdown(
            containerEl,
            '截图包含字幕',
            '关掉后截出来的图不含字幕。硬字幕在画面里，关不掉。',
            { yes: '包含字幕', no: '不包含字幕' },
            settings.snapshotSubtitle === false ? 'no' : 'yes',
            (v) => (settings.snapshotSubtitle = v === 'yes')
        );
                new Setting(containerEl)
            .setName('截图保存目录位置')
            .setDesc(
                '截图存到哪。留空 = 存到 Obsidian 的附件目录；也可以填仓库里已有的文件夹' +
                    '（边打字边有提示）。'
            )
            .addText((text) => {
                text.setPlaceholder('留空 = 附件默认位置')
                    .setValue(settings.snapshotFolder)
                    .onChange(async (v) => {
                        settings.snapshotFolder = cleanFolderPath(v);
                        await this.plugin.saveSettings();
                    });
                attachFolderSuggest(this.app, text.inputEl, (folder) => {
                    text.setValue(folder);
                    settings.snapshotFolder = cleanFolderPath(folder);
                    void this.plugin.saveSettings();
                });
            });
        new Setting(containerEl).setName('语法说明').setHeading();
        const ul = containerEl.createEl('ul');
        ul.createEl('li', { text: '{@关键词} → 播放文件名包含「关键词」的视频，从头播' });
        ul.createEl('li', { text: '{@关键词&03:28} → 跳到 03:28 播放' });
        ul.createEl('li', {
            text: '{@关键词&03:28|05:10|12:32} → 三个时间各自是可点的小链接，点哪个跳哪个',
        });
        ul.createEl('li', { text: '时间格式支持 mm:ss 与 hh:mm:ss' });
        ul.createEl('li', {
            text: '光标停在链接内部或紧贴两端边界时，保留 {@...} 原文，方便直接编辑',
        });
            }
}
module.exports = NanachiLinkerPlugin;
module.exports.__internals = {
    DEFAULT_SETTINGS,
    TIMING,
    API_VERSION,
    NO_PLAYER_MESSAGE,
    WINDOW_AMBIGUOUS_MESSAGE,
    LINK_EXISTS_MESSAGE,
    DURATION_EXCEEDED_MESSAGE,
    DELETE_HINT_MESSAGE,
    FILM_ICON,
    CLOCK_ICON,
    SCISSORS_ICON,
    CAMERA_ICON,
    FOLDER_ICON,
    SNAP_FORMAT,
    SNAP_API_FORMAT,
    SNAP_RESOLUTION_OPTIONS,
    SNAP_PX_TARGET,
    SNAP_QUALITY_MIN,
    clampQuality,
    SNAP_TIME_ONLY_MESSAGE,
    ACTIVATE_WINDOW_MESSAGE,
    SNAP_NO_IMAGE_MESSAGE,
    SNAP_SAVE_FAILED_MESSAGE,
    SNAP_FOLDER_MISSING_MESSAGE,
    SNAP_NAME_MAX,
    buildRequest,
    callPlayer,
    parseApiOutput,
    apiErrorText,
    playbackOf,
    createLinkRegex,
    parseTimeToSeconds,
    formatTime,
    keywordOf,
    buildTooltip,
    normalizeExtensions,
    snapshotFileName,
    cleanFolderPath,
    normalizePathInput,
    scanTextLinks,
    relocateLink,
    timeRangesAt,
    timeIndexAt,
    linkTextWithoutTime,
    linkTextWithTime,
    buildLinkDom,
    findBlocked,
    CLI_SPEC,
    describeLinks,
};
