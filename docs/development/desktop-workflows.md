# Desktop workflows

## Windows build

Install the Tauri prerequisites, Rust, Git for Windows and Node.js. From the repository root, run `npm ci` and `npm --prefix extension-host ci --ignore-scripts`. Run `bash scripts/download-node.sh --host` in Git Bash to prepare the Node.js sidecar and its hash list. Then run `npm run build:windows`.

Start `target/release/dscode.exe`. Keep `node.exe`, `allowed-hashes.json` and the `extension-host` directory beside it. This build uses the system WebView2 runtime. It produces an unpacked application.

## Windows installers

After preparing the dependencies and Node.js sidecar above, run `npm run installers:windows` on x64 Windows. Tauri downloads its NSIS and WiX tools on first use. Both packages include the extension host and its Node.js runtime. Windows may need internet access to install WebView2. The installers are unsigned.

- For a per-user install, run `target/release/bundle/nsis/DSCode_<version>_x64-setup.exe`.
- For a machine-wide install, run `target/release/bundle/msi/DSCode_<version>_x64_en-US.msi` as an administrator.

Use a clean Windows test account with no DSCode installation or running instance. `npm run check:installers` silently installs the EXE in a temporary directory, launches DSCode, tests the extension host and uninstalls it. It extracts the MSI into a temporary administrative image and runs the same launch check. For a full MSI installation and removal, use `npm run check:installers -- -InstallMsi` on an elevated disposable Windows runner. Both modes check the packaged runtime files and Node.js hash.

The **Windows installers** GitHub Actions workflow runs on pushes to `main` and `master`, pull requests and manual dispatch. Download `DSCode-windows-x64` from a successful run. Tagged releases use the separate **Release** workflow.

### Upgrading Windows installations

Open **Settings → Updates → Check for updates** to compare your version with the latest stable GitHub release. This request runs only when you click the button. **Open GitHub releases** opens the official download page. On older builds, go directly to [GitHub Releases](https://github.com/dmware-net/dscode/releases/latest).

1. Download the same package type you originally installed. Setup EXE installs for the current user. MSI installs for all users and needs administrator rights. For a portable ZIP, extract the new archive to a fresh directory.
2. Save your work, stop running tasks and select **Quit** from the DSCode tray menu. Closing the window leaves DSCode running.
3. Run the new installer and keep the existing directory. You can upgrade without uninstalling first. Reopen DSCode and check the installed version in Settings.

The installers retain the application identity and the MSI upgrade code from 0.3.0. Downgrades are disabled. The update check does not download or execute packages.

To exercise an upgrade locally, keep both builds in the bundle directories and run `npm run check:installers -- -UpgradeFrom 0.3.0`. Add `-InstallMsi` on an elevated test runner. The checks launch the application before and after the upgrade and verify that Windows reports a single installed copy at the expected version. CI generates a lower-version package from the current executable to exercise installer behavior; use a real previous build to test changes to application data.

### Windows background performance

When DSCode hides in the tray, it requests WebView2's low memory target. Restoring the window requests normal memory use. Older runtimes without this interface keep their default behavior. Terminals and extension processes can keep running. Run `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/measure-desktop.ps1 -SampleTray` to compare visible and hidden process-tree memory in an isolated browser profile.

## Editing

- Press **Ctrl+P** for Quick Open and **Ctrl+Shift+P** for commands. Quick Open caches paths for up to 30 seconds and uses an estimated 48 MiB index budget. Larger trees fall back to filesystem scans. External changes may take up to 30 seconds to appear when a watcher is unavailable.
- Press **Ctrl+\\** to split or join editors. Use **Ctrl+1** and **Ctrl+2** to focus a pane. Both panes share the same buffer for a given file.
- Press **Ctrl+K**, then **S** to save all. Recovered files require a manual save before autosave resumes. Drafts are stored locally in WebView IndexedDB and can include sensitive source text. A crash before the next backup transaction completes can lose recent edits.
- Closing the main window hides it in the tray. Quit from the tray to end the process.

## Extension compatibility

DSCode loads CommonJS extensions with a `package.json` and a `main` entry point. Only install code you trust. For development, set `DSCODE_EXTENSIONS_DIR` to a directory containing one subdirectory per extension before launching DSCode. Restart after replacing an existing extension. Each subdirectory should contain its manifest, entry point and runtime dependencies.

The host discovers manifests before announcing readiness. Commands and languages declared under `contributes` can activate their owner on first use. DSCode also handles `*`, `onStartupFinished`, `onLanguage`, `onLanguage:<id>` and `onCommand:<id>`. Some other activation events still cause eager loading. File associations support exact filenames and extensions, with longer suffixes taking precedence.

The editor connects completion, hover, definitions, references, document symbols, formatting, declaration, implementation, type definition, signature help, highlights, folding, selection ranges, range and on-type formatting, rename and code actions. Diagnostic collections contribute markers to the Problems panel. Disposing one collection preserves reports from other collections.

Rename and quick fixes currently support text edits within the originating document. DSCode rejects edits spanning other files to avoid applying only part of a change. `TextEditor.edit`, `insertSnippet` and single-document `workspace.applyEdit` target the active Monaco buffer. An edit can fail if the user switches documents or edits the buffer before the request arrives. Save the document to persist accepted changes.

### Verifying the host

- `npm --prefix extension-host test -- --runInBand` checks API behavior.
- `cargo test --locked -p dscode --test windows_ipc -- --ignored` starts the built Node host and loads temporary extensions over Windows named pipes. It checks lazy activation, shared dependency exports, provider responses, selection-aware commands and disposal.
- `node scripts/check-extension-host.mjs` launches the Windows release with a temporary extension directory and browser profile. Two test extensions exercise startup, command activation, dependency exports and diagnostics. The script terminates its own process tree and removes the temporary files. DSCode still uses its normal logs and extension storage.

These checks use purpose-built test extensions. They do not establish compatibility with any particular Marketplace extension.

## Testing and debugging

The **Tests** tab in the lower panel offers commands based on files in the workspace root. It recognizes Node.js package managers, Cargo, Go modules and Python projects. Confirm the command and working directory before executing project code. Each run gets a separate terminal. Use **Ctrl+C** in the terminal to interrupt it. Results appear as terminal output.

Configure the debugger in the environment that starts DSCode:

| Variable | Required value |
| --- | --- |
| `DSCODE_PYTHON` | Absolute path to a Python interpreter with `debugpy` installed. DSCode starts `-m debugpy.adapter`. |
| `DSCODE_NODE_DAP` | Absolute path to a JavaScript debug adapter executable that speaks DAP over standard input and output and accepts `launch` with `program` and `cwd`. A Node runtime alone does not provide this interface. |

Restart DSCode after changing the environment. Open a saved `.py`, `.js`, `.mjs` or `.cjs` file, click the gutter to set breakpoints, and press Start in **Run and Debug**. The workspace folder is the working directory. At a stop, select a stack frame, expand a scope in Variables, or evaluate an expression in the Debug Console. Expressions run in the debugged program. This launch path does not parse `launch.json`.

To exercise the protocol with a test adapter, run `cargo test --locked -p dscode-dap --test stdio -- --ignored`. After building the extension host, run `cargo test --locked -p dscode --test windows_ipc -- --ignored` on Windows to exercise live edits, completion, selection and save events over named pipes.

## Source control

The staged diff compares HEAD with the index; the unstaged diff compares the index with disk. Save editor changes first to include them in the working tree. Discard on a tracked file restores its indexed content. Pull uses the same branch name on `origin` and requires a clean checkout for a fast-forward. Resolve divergent history with Git before syncing.

## Windows comparison

Run `.\scripts\measure-desktop.ps1 -Runs 3` in a PowerShell environment that allows local scripts. Pass `-VSCode` or `-DSCode` to override the executable paths. Use an idle desktop, with no user extensions installed in DSCode. The script creates temporary browser and VS Code profiles. DSCode still uses its normal application settings and extension directory. Each sample launches a new process, then terminates its process tree. Leave the benchmark windows untouched.

`WindowMs` measures the first detected native window. `EightButtonsMs` measures the first sample with at least eight accessible buttons. A blank value means the threshold was never observed. The latter is a rough UI milestone; application layouts differ. Neither measurement establishes time to first editable document. The script sums private committed bytes and working sets of the process tree at ten seconds by default. Working sets can count shared pages multiple times. Compare the first launch separately from subsequent launches, which reuse profiles and filesystem caches.

### Local measurements, December 25, 2026

Three launches on one Windows x64 machine, without a workspace, using DSCode 0.3.0 release and VS Code 1.151.1. Each cell lists runs 1, 2 and 3 in order. The first run used a fresh profile. Filesystem caches were not flushed.

| Metric | DSCode | VS Code |
| --- | --- | --- |
| Native window (ms) | 904, 64, 80 | 641, 478, 434 |
| Eight accessible buttons (ms) | 1888, 1000, 892 | 3394, 1723, 1673 |
| Private commit (MiB) | 249.3, 242.4, 239.4 | 1268.4, 1204.8, 1158.7 |
| Summed working set (MiB) | 537.5, 526.4, 525.1 | 1602.9, 1534.3, 1522.3 |

DSCode started its Node.js child on all three runs. The two applications load different built-in features and expose different controls. These samples do not predict memory use or responsiveness during editing.

For cached Quick Open ranking, run `cargo test --release --locked -p dscode --bin dscode quick_open_cached_latency -- --ignored --nocapture`. An isolated optimized Rust run of the same ranking function and test measured 25.2 ms median and 36.1 ms p95 across 50 queries against 100,000 synthetic paths. This excludes indexing, IPC and rendering.
