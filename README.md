# Nanachi Linker

**English** · [中文](#中文说明)

Turn plain-text video links in your notes into clickable links that open a local video at an exact
timestamp — and let you paste the current frame into the note.

Works with **nanachi player** (Windows). Requires the player's `--api-call` interface.

---

## Quick start

1. Install nanachi player and remember the path to `nanachi-player.exe`.
2. Copy `main.js`, `manifest.json` and `styles.css` into
   `<your vault>/.obsidian/plugins/nanachi-linker/`, then enable **Nanachi Linker** in
   *Settings → Community plugins*.
3. In the plugin settings, fill in:
   - **Video folder** — the folder holding your videos (subfolders are searched too).
   - **nanachi player path** — the path from step 1, or just `nanachi-player.exe` if it is on `PATH`.
4. Write a link in a note and click it.

## Usage

| You write | What happens |
| --- | --- |
| `{@keyword}` | Plays the video whose file name contains `keyword` |
| `{@keyword&07:23}` | Plays it from 07:23 |
| `{@keyword&07:23|12:00}` | Each time is its own clickable link |

Right-click inside the editor:

| Menu item | What it does |
| --- | --- |
| Insert video | Reads the file name of the video that is playing and writes `{@name}` |
| Insert timestamp | Writes the current playback position; on an existing link it appends to that link |
| Delete link or timestamp | Removes the whole link, or only the timestamp you right-clicked |
| Insert screenshot | Saves the frame and inserts it on the line **below the link you right-clicked** |
| Reveal in file explorer | Opens the video's folder with the file selected |

**Screenshots do not interrupt playback.** The player grabs the frame with its own off-screen engine,
so the video you are watching keeps playing while another file is captured.

## FAQ

**Clicking a link does nothing.** Check *nanachi player path* first. If the path is correct, the player
may have failed to start — try running `nanachi-player.exe --api-call` once from a terminal.

**"No window is playing" even though I'm watching a video.** If you opened that video by
double-clicking it in Explorer, enable **"Allow local plugin control"** in the player's *More
settings* and restart the player. Windows opened through a note link are registered automatically.

**"The same video is open in more than one window."** Close the extra windows, then try again —
the plugin will not guess which one you meant.

## Known limitations

- **Windows only** (desktop Obsidian).
- Time accuracy is frame-level: the captured frame may be one frame off the requested timestamp.
- Screenshots include soft subtitles by default; you can turn that off in the settings. Hard-coded
  subtitles are part of the picture and cannot be removed.
- The plugin only knows the videos in your configured folder — network paths and URLs are not supported.

## License

MIT · Author: **nnq7**

---

## 中文说明

把笔记里的关键词链接交给本地 **nanachi player**：点一下就能播放对应视频并跳到指定时间点，
同一视频已在播时直接跳转；右键还能把「正在播的视频名 / 当前秒数 / 某一刻的画面」写回笔记。

### 快速开始

1. 装好 nanachi player，记下 `nanachi-player.exe` 的完整路径。
2. 把 `main.js`、`manifest.json`、`styles.css` 复制到
   `<你的仓库>/.obsidian/plugins/nanachi-linker/`，在「设置 → 第三方插件」里启用 **Nanachi Linker**。
3. 在插件设置里填两项：**视频文件目录**、**nanachi player 路径**（已加入 PATH 的可以只写 `nanachi-player.exe`）。

### 用法

| 写法 | 效果 |
| --- | --- |
| `{@关键词}` | 播放文件名包含「关键词」的视频 |
| `{@关键词&07:23}` | 从 07:23 开始播 |
| `{@关键词&07:23|12:00}` | 两个时间点，各自可点 |

右键菜单：插入视频 / 插入时间节点 / 删除链接或时间节点 / 插入截图 / 在系统资源管理器中显示。

**截图不会打断播放**：播放器用独立的无窗口引擎取帧，你正在看的那一部不受影响。
截图会落在**右键那条链接的下一行**，落点与光标无关。

### 常见问题

- **点链接没反应**：先查「nanachi player 路径」。路径没错的话，可能是播放器起不来 ——
  在终端里跑一次 `nanachi-player.exe --api-call` 看有没有反应。
- **明明在看视频，却说「没找到正在播放的视频」**：那是从资源管理器双击打开的视频。
  去播放器「更多设置」打开**「允许本机插件控制」**并重启播放器；通过链接打开的窗口不受此限制。
- **「同一部视频同时开在多个窗口里」**：先关掉多余的窗口再试 —— 插件不会替你猜是哪一个。

### 已知限制

- 仅 Windows 桌面版。
- 时间精度到帧：截到的画面可能与请求的时刻差一帧。
- 截图默认包含软字幕（可在设置里关掉）；硬字幕在画面里，关不掉。
- 只认「视频文件目录」里的本地文件，不支持网络路径与 URL。

### 许可

MIT · 作者：**nnq7**
