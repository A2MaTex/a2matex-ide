# A2MaTeX Studio

Desktop IDE để xây dựng, kiểm thử và đóng gói workflow automation Android cho hệ sinh thái A2MaTeX. Studio dùng Electron + React + TypeScript; renderer được cách ly và chỉ làm việc với hệ điều hành qua preload API có type.

## Yêu cầu

- Node.js 22 trở lên
- npm 10 trở lên
- Linux cần các system library của Electron và display server; có thể dùng xvfb-run trong CI

## Chạy desktop app

```bash
npm install
npm run dev:desktop
```

Lệnh trên khởi động Vite dev server và Electron với hot reload cho renderer. Chỉ chạy giao diện web để phát triển nhanh:

```bash
npm run dev:web
```

Build và chạy bản production local:

```bash
npm run build:desktop
npm exec electron .
```

Nếu shell đang đặt ELECTRON_RUN_AS_NODE, bỏ biến đó trước khi chạy Electron:

```bash
env -u ELECTRON_RUN_AS_NODE npm run dev:desktop
```

## ADB for Test Run and Android Inspector

Both features use the same executable selected by Electron main. Selection order:

1. `A2MATEX_ADB_PATH` in the environment that starts Studio.
2. `A2MATEX_ADB_PATH` in the Studio root `.env` during development.
3. `platform-tools/adb` (Linux) or `platform-tools/adb.exe` (Windows) beside the
   selected Runtime executable.

This is a launch-time setting, not a compiled path. Studio reads it once and
passes `--adb-executable=<absolute-path>` to its managed Runtime. The Inspector
uses the same selection. Restart the entire desktop app after changing it;
renderer hot reload is not enough. There is no implicit PATH fallback in the
integrated desktop flow.

### Linux development

If `adb devices -l` already sees your device, find that executable:

```bash
command -v adb
```

Edit the existing `a2matex-ide/.env`, keeping its API/auth settings. For example,
if the command returns `/usr/bin/adb`, add:

```dotenv
A2MATEX_ADB_PATH=/usr/bin/adb
```

Alternatively use your downloaded Platform Tools executable:

```dotenv
A2MATEX_ADB_PATH=/home/your-user/Documents/platform-tools/adb
```

Use one setting, an absolute file path without command arguments. Values such
as `$HOME/...` and `~/...` are not expanded by the `.env` parser. Paths containing
spaces may be quoted. The main-process log reports `adb_executable_selected`
with source `environment`, `development-file` or `bundled`, without printing
credentials or a full configuration dump.

Build the updated Runtime once from its repo, then restart Studio:

```bash
cd ../a2matex-runtime
make build
cd ../a2matex-ide
npm run dev
```

Development Studio uses `../a2matex-runtime/bin/a2matex-runtime` by default, not
the copy under `resources/runtime`. Do not run `make run` alongside Studio;
Studio owns its Runtime and the execution store.

### Windows development

Find ADB in PowerShell with `(Get-Command adb).Source`, or locate the extracted
Platform Tools directory. Set the absolute executable path in Studio's `.env`:

```dotenv
A2MATEX_ADB_PATH="C:\Android\platform-tools\adb.exe"
```

Keep the other Platform Tools files, including its DLLs, in the same directory.
From the Runtime repo, rebuild the executable used by development Studio:

```powershell
go build -buildvcs=false -o bin/a2matex-runtime.exe ./cmd/agent
Set-Location ../a2matex-ide
npm run dev
```

These steps configure the Windows ADB path; native Windows managed startup has
not been verified. The current Windows Studio launcher also uses an existing
`--owner-stdio` argument that Runtime does not yet accept. That separate owner
handshake mismatch must be resolved before claiming Windows desktop integration
ready; it is not an ADB-path failure.

### Packaged builds

Provide the complete, matching Platform Tools distribution in each target's
resources directory before packaging. The existing Electron Builder
`extraResources` rules include the entire directory:

```text
resources/runtime/
  linux-x64/
    a2matex-runtime
    platform-tools/
      adb
      ...other Linux Platform Tools files
  win32-x64/
    a2matex-runtime.exe
    platform-tools/
      adb.exe
      AdbWinApi.dll
      AdbWinUsbApi.dll
      ...other Windows Platform Tools files
```

`npm run build:runtime` builds Runtime binaries; it does not download Platform
Tools. Package the appropriate platform's distribution and preserve executable
permissions on Linux. The app resolves these files relative to the actual
Runtime executable, so installation location and current directory do not
matter. Packaged Studio ignores the development `.env` ADB setting; an explicit
process environment override remains available.

### Verify and troubleshoot

1. Fully quit and reopen Studio after changing ADB settings or rebuilding Runtime.
2. Open Test Run and click **Refresh devices**. A connected, authorized and
   boot-ready Android device should appear as READY.
3. Refresh Android Inspector. It should enumerate the same connected device,
   though the two screens apply their existing readiness/presentation rules.
4. Missing ADB errors: check the selected absolute path or bundled directory.
   Permission/start errors: check executable permissions, dependencies and the
   host platform. `unauthorized` devices require accepting Android's debugging
   prompt; `offline` devices require reconnecting before refresh.
5. A stale environment variable overrides `.env`; remove/update the shell value
   if the log reports `source: environment` unexpectedly.

No ADB server restart, phone command or database deletion is required just to
change the selected executable. A managed Runtime is not configured by the
standalone repo's `configs/config.yaml` unless Studio explicitly passes that
file. Standalone Runtime still supports YAML and an explicit override:

```bash
./bin/a2matex-runtime --config configs/config.yaml --adb-executable /usr/bin/adb
```

## Project format (schema v1)

Project đang author là một thư mục:

```text
my-automation/
├── a2matex.project.json
└── workflows/
    └── main.workflow.json
```

Create/Open/Save/Save As chạy qua Electron main process. Renderer chỉ giữ location token được main process cấp, không nhận quyền đọc một path tùy ý. File JSON được validate bằng Zod và ghi theo cơ chế temporary-file + fsync + rename để giảm nguy cơ project bị hỏng.

Web preview dùng in-memory repository; dữ liệu không tồn tại sau khi reload.

## Visual workflow editor

Workspace Phase 2 cung cấp:

- React Flow canvas và node palette có search/category/drag-drop.
- Bốn node built-in: Start, Delay, Tap và Log.
- Schema-driven Inspector và Problems navigation.
- Domain validation cho property, port, cardinality, reference và cycle.
- Undo/redo, delete, duplicate, copy/paste và revision-safe dirty state.

Phím tắt:

- Ctrl/Cmd+S: save
- Ctrl/Cmd+Z và Ctrl/Cmd+Shift+Z: undo/redo
- Ctrl/Cmd+C và Ctrl/Cmd+V: copy/duplicate node
- Delete/Backspace: xóa node đang chọn
- /: focus node search

## Kiểm tra chất lượng

CI chạy kiểm tra định dạng, lint, typecheck và build. Kiểm tra hành vi workflow
thực hiện thủ công bằng Test Run trong Studio.

```bash
npm run quality
```

Các lệnh riêng:

- npm run lint
- npm run typecheck
- npm run build:desktop
- npm run format:check

## Tài liệu

- [`docs/`](docs/README.md): requirements, thiết kế, kế hoạch và decision log của project.
- [`specs/`](specs/README.md): kiến trúc chuẩn tắc và ADR chi phối implementation.
