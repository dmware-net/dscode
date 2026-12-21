# Changelog

All notable changes to DSCode will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- The npm binary wrapper package is now `dscode-app` (moved to `packages/npm`).
- README refreshed for the dmware-net organisation, plus UI fixes.

### Fixed

- Rust snippets in the README and library guide now compile (#35).
- Formatting in the LSP integration guide (#19).

### Added

- Documentation page on network access and data handling (#34).

## [0.3.0] - 2026-05-10

### Added

- `dscode-app` wrapper packages for npm and PyPI that download the native app from GitHub Releases.
- Portable archives on each release (macOS `.tar.gz`, Windows `.zip`, Linux AppImage) and build provenance attestations.

### Changed

- macOS release builds target Apple Silicon only.

### Fixed

- A Windows test race and the Python wheel build feature configuration.

## [0.2.3] - 2026-04-24

### Fixed

- Intel macOS release builds.

## [0.2.2] - 2026-04-24

### Fixed

- macOS builds are ad-hoc signed, which avoids Gatekeeper "damaged" errors on Apple Silicon.
- OpenSSL build for Intel macOS.

## [0.2.1] - 2026-04-23

### Changed

- README and package descriptions reworded around a fully hackable VS Code alternative.

### Fixed

- Windows builds (jemalloc disabled on Windows) and build fixes across all platforms.

## [0.2.0] - 2026-04-23

### Added

- Splash screen and a working Git panel.
- WebAssembly and NNG integration.

### Changed

- Reworked architecture and abstractions, and updated packaging.
- The root `Cargo.lock` is tracked for reproducible builds.

### Fixed

- Opening a folder.

## [0.1.0] - 2025-04-16

### Added

- VS Code extension compatibility via Node.js extension host with NNG IPC
- Monaco Editor integration with Svelte 4 frontend
- Language provider support for 22 types: Hover, Completion, Diagnostics, SignatureHelp, Rename, CodeLens, CodeActions, Formatting, DocumentHighlights, FoldingRanges, SemanticTokens, DocumentSymbols, WorkspaceSymbols, Definitions, References, DocumentLinks, ColorPresentations, InlineCompletions, CallHierarchy, TypeDefinition, SelectionRanges, and LinkedEditing
- LSP integration via tower-lsp with connection pooling and multi-language support
- Debug Adapter Protocol (DAP) integration for debugging support
- Integrated terminal via xterm.js with PTY support (portable-pty)
- Git integration powered by libgit2 (git2 crate) — clone, diff, blame, branch management
- Extension marketplace for browsing and installing VS Code extensions
- VS Code-compatible theming via CSS custom properties
- Virtualized file tree for fast directory navigation in large workspaces
- Ripgrep-based search (integrated via ignore + grep crates)
- File watcher with notify crate for real-time change detection
- Rope-based text storage (ropey) for efficient editing
- Tree-sitter incremental parsing for syntax awareness
- Command palette and quick open for fast navigation
- Diff viewer for comparing file changes
- Extension sandbox deny-by-default security model with platform isolation
- PathValidator for filesystem access control and traversal prevention
- SecretStorage API backed by OS-native keyring
- Extension host crash recovery with exponential backoff (max 3 restart attempts)
- Resource monitoring panel (sysinfo-based)
- Configuration management system
- Svelte component architecture with 34 components and 11 stores
- Lazy-loaded overlays for performance

### Changed

- Initial release — no prior versions to compare

### Security

- Deny-by-default extension sandbox (macOS: sandbox-exec, Linux: bubblewrap)
- PathValidator enforces workspace allowlist for all filesystem IPC
- Zip Slip prevention during VSIX extraction
- OS keyring integration for extension secret storage

## Deprecation Policy

DSCode follows Semantic Versioning. As a `0.x` project:

- **Minor releases** (`0.x.0`) may introduce breaking API changes.
- **Patch releases** (`0.x.y`) are backwards-compatible bug fixes.
- Public APIs marked with `#[deprecated]` will be kept for at least one minor release cycle before removal.
- Migration notes for breaking changes will be added to this changelog under the relevant version.

## Migration Notes

This is the initial release — no prior versions exist to migrate from.

[Unreleased]: https://github.com/dmware-net/dscode/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/dmware-net/dscode/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/dmware-net/dscode/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/dmware-net/dscode/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/dmware-net/dscode/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/dmware-net/dscode/releases/tag/v0.2.0
