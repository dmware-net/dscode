<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { editorStore, isDocumentDirty, type OpenFile } from '../stores/editor';
  import { useAutoSave } from '../lib/composables/useAutoSave';
  import { documentReady, syncDocument, syncActiveEditors } from '../lib/document-sync';
  import { get } from 'svelte/store';
  import { installedExtensions } from '../stores/session';
  import { contributedLanguage } from '../lib/language-features/associations';
  import { restoreExtensionDiagnostics } from '../lib/language-features/monaco-conversions';
  import { startupPhase } from '../stores/startup';
  import { settingsStore } from '../lib/settings-store';
  import { debugStore } from '../stores/debug';
  import { File, FileCode, FileJson, FileText, Columns2, Pin, X } from 'lucide-svelte';
  import ResizeHandle from './ResizeHandle.svelte';
  import Welcome from './Welcome.svelte';
  import { openDraft } from '../lib/clowd';
  import { initializeMonaco } from '../main';
  import ContextMenu from './ContextMenu.svelte';
  import { systemCommands } from '../lib/contracts/commands';
  import { WindowEventName } from '../lib/contracts/events';
  import { languageFeaturesManager } from '../lib/language-features';
  import { showAlertPrompt, showConfirmPrompt } from '../stores/windowPrompt';

  let editorContainer: HTMLDivElement;
  let editorTabsContainer: HTMLDivElement;
  let editor: any = null;
  let sideEditor: any = null;
  let sideContainer: HTMLDivElement;
  let panes: HTMLDivElement;
  let leftWidth = 50;
  let dragging: string | null = null;
  const sideViews = new Map<string, any>();
  let monaco: any = null;
  let fileWatchUnlisten: (() => void) | null = null;
  const autoSave = useAutoSave(saveFile);
  let monacoLoading = true;
  const breakpointDecorations = new WeakMap<object, string[]>();
  const decorationCache = new Map<string, Map<string, any[]>>();
  const decorationHandles = new WeakMap<object, Map<string, string[]>>();
  let decorationsListener: ((event: Event) => void) | null = null;
  let settingsUnsubscribe: (() => void) | null = null;
  let debugUnsubscribe: (() => void) | null = null;
  let watchedFiles = new Set<string>();
  const modelCache = new Map<string, { file: OpenFile; model: any; dispose: () => void; dirty: boolean; saved: () => void }>();
  const viewStates = new Map<string, any>();

  // Context menu state
  let contextMenuVisible = false;
  let contextMenuX = 0;
  let contextMenuY = 0;
  let contextMenuContext: any = {};

  $: tabs = $editorStore.tabs;
  $: activeTabId = $editorStore.activeTabId;
  $: otherId = $editorStore.otherTabId;
  $: sideFocused = $editorStore.sideFocused;
  $: leftId = sideFocused ? otherId : activeTabId;
  $: rightId = sideFocused ? activeTabId : otherId;
  $: activeTab = tabs.find((t) => t.id === activeTabId);
  $: activeFile = activeTab ? $editorStore.openFiles.get(activeTab.path) : null;
  $: breadcrumbs = activeTab ? activeTab.path.split(/[\\/]/).filter(Boolean) : [];

  function getOrCreateModel(file: OpenFile) {
    const path = file.path;
    const cached = modelCache.get(path);
    if (cached?.file === file) return cached.model;
    const uri = monaco.Uri.file(path);
    const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(file.content, file.language, uri);
    restoreExtensionDiagnostics(path);
    let sync: ReturnType<typeof syncDocument> | undefined;
    const stopSync = startupPhase.subscribe((phase) => {
      if (phase === 'Ready' && !sync) {
        const language = contributedLanguage(path, get(installedExtensions));
        if (language) {
          if (!monaco.languages.getLanguages().some((item: {id: string}) => item.id === language.id)) {
            monaco.languages.register(language);
          }
          file.language = language.id;
          if (model.getLanguageId() !== language.id) monaco.editor.setModelLanguage(model, language.id);
        }
        sync = syncDocument(path, model, isDocumentDirty(file.state));
        void documentReady(path)?.then(() => {
          if (!model.isDisposed()) return invoke('trigger_language_activation', {languageId: model.getLanguageId()});
        })
          .catch(error => console.warn('Language activation failed', error));
      }
    });
    let reloading = false;
    file.attach(() => model.getValue(), (text) => {
      reloading = true;
      try {
        model.setValue(text);
        sync?.saved();
      } finally {
        reloading = false;
      }
    });
    const listener = model.onDidChangeContent(() => {
      if (reloading) return;
      editorStore.markDirty(file);
      if ($editorStore.autoSaveEnabled && !file.recovered) autoSave.schedule(path, $editorStore.autoSaveDelay);
    });
    modelCache.set(path, {
      file, model, dirty: isDocumentDirty(file.state), saved: () => sync?.saved(),
      dispose() {
        decorationCache.delete(path);
        autoSave.cancel(path);
        listener.dispose();
        stopSync();
        sync?.dispose();
        if (editor.getModel() === model) editor.setModel(null);
        if (sideEditor?.getModel() === model) sideEditor.setModel(null);
        file.detach(file.state === 'Closed' ? '' : model.getValue());
        viewStates.delete(uri.toString());
        sideViews.delete(uri.toString());
        model.dispose();
      },
    });
    updateBreakpoints(path, model);
    for (const [key, entries] of decorationCache.get(path) ?? []) {
      applyDecorationKey(model, key, entries);
    }
    return model;
  }

  $: for (const [path, entry] of modelCache) {
    if ($editorStore.openFiles.get(path) !== entry.file) {
      entry.dispose();
      modelCache.delete(path);
    } else {
      if (entry.dirty && entry.file.state === 'Open') {
        autoSave.cancel(path);
        entry.saved();
      }
      entry.dirty = isDocumentDirty(entry.file.state);
    }
  }

  function showModel(instance: any, id: string | null, views: Map<string, any>) {
    const file = id && $editorStore.openFiles.get(id);
    const model = file ? getOrCreateModel(file) : null;
    const currentModel = instance.getModel();
    if (currentModel !== model) {
      if (currentModel) {
        views.set(currentModel.uri.toString(), instance.saveViewState());
      }
      instance.setModel(model);
      const cached = model && views.get(model.uri.toString());
      if (cached) instance.restoreViewState(cached);
    }
  }

  $: if (editor && monaco && $editorStore.openFiles) {
    showModel(editor, leftId, viewStates);
    if (rightId && sideContainer) {
      if (!sideEditor) {
        sideEditor = monaco.editor.create(sideContainer, {
          ...editor.getRawOptions(), model: null, automaticLayout: true,
        });
        registerCommands(sideEditor);
        sideEditor.onDidFocusEditorWidget(() => editorStore.focusGroup(true, sideEditor));
        sideEditor.onDidChangeCursorSelection((event: any) => {
          if (sideFocused) emitSelectionChanged(event);
        });
        sideEditor.onDidScrollChange(() => {
          if (sideFocused) emitVisibleRangesChanged(sideEditor);
        });
      }
      showModel(sideEditor, rightId, sideViews);
    } else if (sideEditor) {
      sideEditor.dispose();
      sideEditor = null;
      sideViews.clear();
    }
    const focused = sideFocused && sideEditor ? sideEditor : editor;
    if ($editorStore.monacoInstance !== focused) editorStore.setMonacoInstance(focused);
  }

  $: if (editor && $startupPhase === 'Ready') {
    const instance = sideFocused ? sideEditor : editor;
    void syncActiveEditors(activeTabId, otherId).then(current => {
      if (!current || !instance || !activeTab || instance.getModel() !== modelCache.get(activeTab.path)?.model) return;
      const selections = instance.getSelections();
      if (selections?.length) emitSelectionChanged({selection: selections[0], secondarySelections: selections.slice(1)});
      emitVisibleRangesChanged(instance);
    }).catch(error => console.warn('Editor focus sync failed', error));
  }

  function toggleSplit() {
    if (otherId) editorStore.join(editor);
    else editorStore.split();
  }

  function registerCommands(instance: any) {
    registerMouseHandlers(instance);
    const ctrl = monaco.KeyMod.CtrlCmd;
    const key = monaco.KeyCode;
    for (const [mode, label, prompt] of [
      ['Ask', 'Ask Clowd about Selection', ''],
      ['Plan', 'Plan a Change with Clowd', ''],
      ['Edit', 'Edit Selection with Clowd', ''],
      ['Ask', 'Generate Tests with Clowd', 'Write tests for this code'],
    ] as const) {
      instance.addAction({
        id: `dscode.clowd.${prompt ? 'tests' : mode.toLowerCase()}`,
        label, precondition: 'editorHasSelection', contextMenuGroupId: '1_clowd',
        keybindings: mode === 'Edit' ? [ctrl | key.KeyI] : [],
        run: () => openDraft(mode, prompt, instance),
      });
    }
    instance.addCommand(ctrl | key.KeyS, () => {
      if (activeTab) void saveFile(activeTab.path);
    });
    instance.addCommand(monaco.KeyMod.chord(ctrl | key.KeyK, key.KeyS), saveAllFiles);
    instance.addCommand(ctrl | monaco.KeyMod.Shift | key.KeyS, saveAllFiles);
    instance.addCommand(ctrl | key.Backslash, toggleSplit);
    instance.addCommand(ctrl | key.Digit1, () => editor.focus());
    instance.addCommand(ctrl | key.Digit2, () => sideEditor?.focus());
    instance.addCommand(ctrl | key.KeyW, () => {
      if (activeTab) void handleTabClose(null, activeTab.id);
    });
  }

  onMount(async () => {
    // Lazy load Monaco Editor
    try {
      await initializeMonaco();
      monaco = await import('monaco-editor');
      monacoLoading = false;
    } catch (error) {
      console.error('Failed to load Monaco Editor:', error);
      return;
    }

    // Configure TypeScript/JavaScript language defaults
    monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
      target: monaco.languages.typescript.ScriptTarget.ES2020,
      allowNonTsExtensions: true,
      moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
      module: monaco.languages.typescript.ModuleKind.CommonJS,
      noEmit: true,
      esModuleInterop: true,
      jsx: monaco.languages.typescript.JsxEmit.React,
      reactNamespace: 'React',
      allowJs: true,
      typeRoots: ['node_modules/@types'],
    });

    monaco.languages.typescript.javascriptDefaults.setCompilerOptions({
      target: monaco.languages.typescript.ScriptTarget.ES2020,
      allowNonTsExtensions: true,
      moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
      module: monaco.languages.typescript.ModuleKind.CommonJS,
      noEmit: true,
      esModuleInterop: true,
      allowJs: true,
    });

    // Enable diagnostics
    monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
      diagnosticCodesToIgnore: [],
    });

    monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions({
      noSemanticValidation: false,
      noSyntaxValidation: false,
      diagnosticCodesToIgnore: [],
    });

    // Get current settings
    const currentSettings = $settingsStore;

    monaco.editor.defineTheme('dscode-dark', {
      base: 'vs-dark', inherit: true,
      rules: [
        {token: 'comment', foreground: '8390A7', fontStyle: 'italic'},
        {token: 'keyword', foreground: 'C6A1FF'},
        {token: 'string', foreground: '9DDBB5'},
        {token: 'number', foreground: 'FFB788'},
        {token: 'type', foreground: '74D3DC'},
      ],
      colors: {
        'editor.background': '#101218', 'editor.foreground': '#DCE2EE',
        'editorLineNumber.foreground': '#727F97', 'editorLineNumber.activeForeground': '#CDD5FF',
        'editor.selectionBackground': '#343E67', 'editor.lineHighlightBackground': '#191D27',
        'editorCursor.foreground': '#A4ADFF', 'editorIndentGuide.background1': '#272C38',
        'editorWidget.background': '#191D27', 'editorWidget.border': '#323949',
      },
    });
    const getMonacoTheme = (theme: string) => {
      switch (theme) {
        case 'light':
          return 'vs';
        case 'dark':
          return 'dscode-dark';
        case 'high-contrast':
          return 'hc-black';
        default:
          return 'vs-dark';
      }
    };

    // Configure Monaco Editor
    editor = monaco.editor.create(editorContainer, {
      model: null,
      theme: getMonacoTheme(currentSettings.theme.colorTheme),
      automaticLayout: true,
      fontSize: currentSettings.editor.fontSize,
      fontFamily: currentSettings.editor.fontFamily,
      padding: {top: 10, bottom: 10},
      lineHeight: 1.55,
      minimap: {
        enabled: currentSettings.editor.minimap,
      },
      lineNumbers: currentSettings.editor.lineNumbers,
      rulers: currentSettings.editor.rulers,
      roundedSelection: false,
      scrollBeyondLastLine: false,
      readOnly: false,
      cursorStyle: 'line',
      wordWrap: currentSettings.editor.wordWrap,
      tabSize: currentSettings.editor.tabSize,
      insertSpaces: currentSettings.editor.insertSpaces,
      glyphMargin: true,
      // Enable IntelliSense features
      suggestOnTriggerCharacters: true,
      quickSuggestions: true,
      parameterHints: {
        enabled: true,
      },
      suggest: {
        showMethods: true,
        showFunctions: true,
        showConstructors: true,
        showFields: true,
        showVariables: true,
        showClasses: true,
        showStructs: true,
        showInterfaces: true,
        showModules: true,
        showProperties: true,
        showEvents: true,
        showOperators: true,
        showUnits: true,
        showValues: true,
        showConstants: true,
        showEnums: true,
        showEnumMembers: true,
        showKeywords: true,
        showWords: true,
        showColors: true,
        showFiles: true,
        showReferences: true,
        showFolders: true,
        showTypeParameters: true,
        showSnippets: true,
      },
    });

    // Store Monaco instance in store
    editorStore.setMonacoInstance(editor);
    editor.onDidFocusEditorWidget(() => editorStore.focusGroup(false, editor));
    registerCommands(editor);
    performance.mark('dscode-editor-ready');

    // Initialize language features manager
    try {
      await languageFeaturesManager.initialize(editor);
      console.log('[EditorArea] Language features initialized');
    } catch (error) {
      console.error('[EditorArea] Failed to initialize language features:', error);
    }

    // Subscribe to settings changes and update editor
    settingsUnsubscribe = settingsStore.subscribe((settings) => {
      if (!editor) return;
      const delay = Math.max(100, settings.editor.autoSaveDelay || 1000);
      if (settings.editor.autoSave !== $editorStore.autoSaveEnabled || delay !== $editorStore.autoSaveDelay) {
        autoSave.clear();
        editorStore.setAutoSave(settings.editor.autoSave);
        editorStore.setAutoSaveDelay(delay);
        if (settings.editor.autoSave) {
          for (const file of $editorStore.openFiles.values()) {
            if (file.state === 'Dirty' && !file.recovered) autoSave.schedule(file.path, delay);
          }
        }
      }

      // Update editor options
      const options = {
        fontSize: settings.editor.fontSize,
        fontFamily: settings.editor.fontFamily,
        tabSize: settings.editor.tabSize,
        insertSpaces: settings.editor.insertSpaces,
        wordWrap: settings.editor.wordWrap,
        lineNumbers: settings.editor.lineNumbers,
        minimap: {
          enabled: settings.editor.minimap,
        },
        rulers: settings.editor.rulers,
      };
      editor.updateOptions(options);
      sideEditor?.updateOptions(options);

      // Update theme
      const monacoTheme = getMonacoTheme(settings.theme.colorTheme);
      monaco.editor.setTheme(monacoTheme);
    });

    debugUnsubscribe = debugStore.subscribe(() => {
      for (const [path, { model }] of modelCache) updateBreakpoints(path, model);
    });

    decorationsListener = (event: Event) => {
      handleDecorationEvent(event as CustomEvent<any>);
    };
    window.addEventListener(WindowEventName.editorDecorations, decorationsListener);

    fileWatchUnlisten = await listen('file-changed', async (event: any) => {
      await handleFileChanged(event.payload.path);
    });

    editor.onDidChangeCursorSelection((e: any) => {
      if (!sideFocused) emitSelectionChanged(e);
    });
    editor.onDidScrollChange(() => {
      if (!sideFocused) emitVisibleRangesChanged(editor);
    });
  });

  function updateBreakpoints(path: string, model: any) {
    const decorations = debugStore.getBreakpoints(path).map((bp) => ({
      range: new monaco.Range(bp.line, 1, bp.line, 1),
      options: {
        isWholeLine: false,
        glyphMarginClassName: bp.enabled ? 'breakpoint-glyph' : 'breakpoint-glyph-disabled',
        glyphMarginHoverMessage: { value: bp.enabled ? 'Breakpoint' : 'Disabled breakpoint' },
      },
    }));

    breakpointDecorations.set(model, model.deltaDecorations(breakpointDecorations.get(model) ?? [], decorations));
  }

  function registerMouseHandlers(instance: any) {
    const currentFile = () => {
      const model = instance.getModel();
      for (const entry of modelCache.values()) if (entry.model === model) return entry.file;
    };
    instance.onMouseDown((e: any) => {
      const target = e.target;
      if (!e.event.leftButton || !target.position || target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
      const file = currentFile();
      if (!file) return;
      debugStore.toggleBreakpoint(file.path, target.position.lineNumber);
      syncBreakpointsWithBackend(file.path);
    });

    // Handle context menu (right-click)
    instance.onContextMenu((e: any) => {
      e.event.preventDefault();
      const file = currentFile();
      if (!file) return;
      instance.focus();

      // Get editor selection state
      const selection = instance.getSelection();
      const hasSelection = selection && !selection.isEmpty();

      // Get file extension
      const fileExt = file.path.split('.').pop();

      // Build context menu context
      contextMenuContext = {
        has_selection: hasSelection,
        editor_focused: true,
        explorer_focused: false,
        resource_extension: fileExt,
        resource_path: file.path,
        language_id: file.language,
        in_debug_mode: !!$debugStore.activeSessionId,
      };

      // Show context menu at mouse position
      contextMenuX = e.event.posx;
      contextMenuY = e.event.posy;
      contextMenuVisible = true;
    });

  }

  async function handleFileChanged(changedPath: string) {
    const openFile = $editorStore.openFiles.get(changedPath);
    if (!openFile) return;

    if (isDocumentDirty(openFile.state)) return;

    try {
      const revision = openFile.revision;
      const content = await invoke<string>('read_file', { path: changedPath });
      if ($editorStore.openFiles.get(changedPath) === openFile && revision === openFile.revision) {
        editorStore.reload(changedPath, content);
      }
    } catch (error) {
      console.error('Failed to reload file:', error);
    }
  }

  // Watch files when tabs change (only new files)
  $: {
    const currentPaths = new Set(tabs.map((t) => t.path));
    for (const path of currentPaths) {
      if (!watchedFiles.has(path)) {
        watchedFiles.add(path);
        invoke('start_watching_file', { path }).catch((err: any) => {
          console.error('Failed to watch file:', path, err);
        });
      }
    }
    for (const path of watchedFiles) {
      if (!currentPaths.has(path)) {
        invoke('stop_watching_file', { path }).catch((err: any) => {
          console.error('Failed to stop watching file:', path, err);
        });
      }
    }
    watchedFiles = currentPaths;
  }

  $: if (activeTabId && editorTabsContainer) {
    requestAnimationFrame(() => {
      const activeEl = editorTabsContainer.querySelector('.tab.active');
      if (activeEl) {
        activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
      }
    });
  }

  onDestroy(() => {
    autoSave.clear();
    for (const entry of modelCache.values()) entry.dispose();
    modelCache.clear();
    sideEditor?.dispose();
    editorStore.setMonacoInstance(null);
    if (editor) {
      const currentModel = editor.getModel();
      if (currentModel) {
        viewStates.set(currentModel.uri.toString(), editor.saveViewState());
      }
      editor.dispose();
    }

    if (decorationsListener) {
      window.removeEventListener(
        WindowEventName.editorDecorations,
        decorationsListener as EventListener
      );
      decorationsListener = null;
    }

    if (fileWatchUnlisten) {
      fileWatchUnlisten();
    }

    if (settingsUnsubscribe) settingsUnsubscribe();
    if (debugUnsubscribe) debugUnsubscribe();

    for (const path of watchedFiles) {
      invoke('stop_watching_file', { path }).catch(() => {});
    }

    viewStates.clear();
  });

  async function saveFile(path: string) {
    autoSave.cancel(path);
    try {
      await editorStore.saveFile(path, systemCommands.writeFile);
    } catch (error) {
      await showAlertPrompt(`Failed to save ${path}: ${error}`, { level: 'error' });
    }
  }

  async function saveAllFiles() {
    try {
      await editorStore.saveAll(systemCommands.writeFile);
    } catch (error) {
      await showAlertPrompt(`Failed to save files: ${error}`, { level: 'error' });
    }
  }

  function handleTabClick(tabId: string) {
    editorStore.switchTab(tabId);
    $editorStore.monacoInstance?.focus();
  }

  async function handleTabClose(e: MouseEvent | null, tabId: string) {
    if (e) e.stopPropagation();

    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) return;

    if (tab.isDirty) {
      const file = $editorStore.openFiles.get(tab.path);
      if (!file) return;
      const revision = file.revision;
      autoSave.cancel(tab.path);
      const filename = tab.label;
      const action = await showConfirmPrompt(
        `Do you want to save the changes you made to ${filename}?\n\nYour changes will be lost if you don't save them.`,
        { level: 'warning', confirmLabel: 'Save', cancelLabel: "Don't Save", secondaryLabel: 'Cancel' }
      );

      if ($editorStore.openFiles.get(tab.path) !== file || file.revision !== revision) return;
      if (action === true) {
        await saveFile(tab.path);
        if (file.state !== 'Open' || file.revision !== revision) return;
      } else if (action !== false) {
        if ($editorStore.autoSaveEnabled && !file.recovered) autoSave.schedule(tab.path, $editorStore.autoSaveDelay);
        return;
      }
    }

    if (editor) {
      const currentModel = editor.getModel();
      if (currentModel) {
        viewStates.set(currentModel.uri.toString(), editor.saveViewState());
      }
    }

    editorStore.closeTab(tabId, true);
  }

  async function syncBreakpointsWithBackend(filePath: string) {
    try {
      const breakpoints = debugStore.getBreakpoints(filePath);
      const backendBreakpoints = breakpoints.filter(bp => bp.enabled).map((bp) => ({
        line: bp.line,
        condition: bp.condition || null,
      }));

      // Call backend to set breakpoints for this file
      await invoke('set_breakpoints', {
        sessionId: $debugStore.activeSessionId,
        filePath,
        breakpoints: backendBreakpoints,
      });

      console.log('[Debug] Synced breakpoints for', filePath, backendBreakpoints);
    } catch (error) {
      console.error('[Debug] Failed to sync breakpoints:', error);
    }
  }

  function getSelectionPayload(selection: any) {
    return {
      start: { line: selection.startLineNumber - 1, character: selection.startColumn - 1 },
      end: { line: selection.endLineNumber - 1, character: selection.endColumn - 1 },
      anchor: {
        line: selection.selectionStartLineNumber - 1,
        character: selection.selectionStartColumn - 1,
      },
      active: { line: selection.positionLineNumber - 1, character: selection.positionColumn - 1 },
      isReversed: selection.direction === monaco.SelectionDirection.RTL,
    };
  }

  function emitSelectionChanged(event: any) {
    if (!activeTab) return;
    const primary = getSelectionPayload(event.selection);
    const secondary = event.secondarySelections?.map(getSelectionPayload) ?? [];

    invoke('editor_selection_changed', {
      uri: activeTab.path,
      selection: primary,
      selections: [primary, ...secondary],
    }).catch((err) => console.error('Failed to send selection change:', err));
  }

  function emitVisibleRangesChanged(instance: any) {
    if (!activeTab || !instance) return;
    const model = instance.getModel();
    if (!model) return;

    const ranges = instance.getVisibleRanges().map((range: any) => ({
      start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
      end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
    }));

    invoke('editor_visible_ranges_changed', {
      uri: activeTab.path,
      ranges,
    }).catch((err) => console.error('Failed to send visible ranges:', err));
  }

  function handleDecorationEvent(event: CustomEvent<any>) {
    const detail = event.detail;
    if (!detail || !detail.uri || !detail.key) {
      return;
    }

    const entries = Array.isArray(detail.decorations) ? detail.decorations : [];
    let cacheForFile = decorationCache.get(detail.uri);
    if (!cacheForFile) {
      cacheForFile = new Map();
      decorationCache.set(detail.uri, cacheForFile);
    }

    cacheForFile.set(detail.key, entries);

    const model = modelCache.get(detail.uri)?.model;
    if (model) applyDecorationKey(model, detail.key, entries);
  }

  function applyDecorationKey(model: any, key: string, entries: any[]) {
    if (!editor || !monaco) return;
    const decorations = (entries || [])
      .map((entry) => {
        const rangeData = entry.range ?? entry;
        if (!rangeData || !rangeData.start || !rangeData.end) {
          return null;
        }
        const options = entry.renderOptions ?? entry.options ?? {};
        return {
          range: new monaco.Range(
            rangeData.start.line + 1,
            rangeData.start.character + 1,
            rangeData.end.line + 1,
            rangeData.end.character + 1
          ),
          options,
        };
      })
      .filter(Boolean);

    const handles = decorationHandles.get(model) ?? new Map<string, string[]>();
    handles.set(key, model.deltaDecorations(handles.get(key) ?? [], decorations));
    decorationHandles.set(model, handles);
  }
</script>

<div class="editor-area" role="main" aria-label="Editor">
  <div class="tab-strip" class:hidden={!tabs.length}>
  <div class="editor-tabs" role="tablist" aria-label="Open files" bind:this={editorTabsContainer}>
    {#if tabs.length}
      {#each tabs as tab (tab.id)}
        <div
          class="tab"
          class:active={tab.id === activeTabId}
          class:secondary={tab.id === otherId}
          class:pinned={tab.isPinned}
          title={tab.path}
          draggable="true"
          on:dragstart={(e) => {
            dragging = tab.id;
            e.dataTransfer?.setData('text/plain', tab.path);
          }}
          on:dragover|preventDefault
          on:drop|preventDefault={() => {
            if (dragging) editorStore.moveTab(dragging, tab.id);
            dragging = null;
          }}
          on:dragend={() => (dragging = null)}
          on:auxclick={(e) => {
            if (e.button === 1) handleTabClose(e, tab.id);
          }}
          role="tab"
          aria-selected={tab.id === activeTabId}
          tabindex="0"
          on:click={() => handleTabClick(tab.id)}
          on:keydown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') handleTabClick(tab.id);
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
              e.preventDefault();
              const at = tabs.indexOf(tab);
              const next = tabs[(at + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
              if (e.shiftKey) editorStore.moveTab(tab.id, next.id);
              else handleTabClick(next.id);
            }
          }}
        >
          <span class="tab-icon">
            {#if tab.label.endsWith('.rs')}
              <FileCode size={14} />
            {:else if tab.label.endsWith('.ts')}
              <FileCode size={14} />
            {:else if tab.label.endsWith('.js')}
              <FileCode size={14} />
            {:else if tab.label.endsWith('.svelte')}
              <FileCode size={14} />
            {:else if tab.label.endsWith('.json')}
              <FileJson size={14} />
            {:else if tab.label.endsWith('.md')}
              <FileText size={14} />
            {:else}
              <File size={14} />
            {/if}
          </span>
          <span class="tab-label">{tab.label}</span>
          <button
            class="pin"
            title={tab.isPinned ? 'Unpin tab' : 'Pin tab'}
            aria-pressed={tab.isPinned}
            on:click|stopPropagation={() => editorStore.togglePin(tab.id)}
          ><Pin size={13} /></button>
          {#if tab.isDirty}
            <span class="dirty-indicator">&#9679;</span>
          {/if}
          <button
            class="tab-close"
            on:click|stopPropagation={(e) => handleTabClose(e, tab.id)}
            title="Close (Ctrl+W)" aria-label={'Close ' + tab.label}
          >
            &times;
          </button>
        </div>
      {/each}
    {/if}
  </div>
  {#if activeTab}
    <button class="split" on:click={toggleSplit} title={otherId ? 'Join editors' : 'Split editor (Ctrl+\\)'}>
      {#if otherId}<X size={15} />{:else}<Columns2 size={15} />{/if}
    </button>
  {/if}
  </div>

  {#if breadcrumbs.length > 0}
    <div class="breadcrumbs">
      {#each breadcrumbs as crumb, i}
        {#if i > 0}
          <span class="breadcrumb-separator">/</span>
        {/if}
        <span class="breadcrumb-item" class:last={i === breadcrumbs.length - 1}>
          {crumb}
        </span>
      {/each}
    </div>
  {/if}

  {#if !tabs.length}<Welcome />{/if}
  <div class="panes" class:hidden={!tabs.length} bind:this={panes}>
  <div class="editor-container" class:focused={otherId && !sideFocused} style:flex-basis={otherId ? `${leftWidth}%` : '100%'} bind:this={editorContainer}>
    {#if monacoLoading}
      <div class="editor-loading">
        <div class="loading-spinner"></div>
        <p>Loading editor...</p>
      </div>
    {/if}
  </div>
  {#if rightId}
    <ResizeHandle direction="horizontal" on:resize={(event) => {
      leftWidth = Math.max(20, Math.min(80, leftWidth + event.detail.delta * 100 / panes.clientWidth));
    }} />
    <div class="editor-container" class:focused={sideFocused} bind:this={sideContainer}></div>
  {/if}
  </div>

  {#if activeFile && isDocumentDirty(activeFile.state)}
    {#if activeFile.recovered}
      <div class="save-indicator" role="status">Recovered draft · Review before saving (Ctrl+S)</div>
    {/if}
  {/if}
</div>

<!-- Context Menu -->
<ContextMenu
  visible={contextMenuVisible}
  x={contextMenuX}
  y={contextMenuY}
  location="editor/context"
  context={contextMenuContext}
  onClose={() => (contextMenuVisible = false)}
/>

<style>
  .editor-area {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background-color: var(--editor-bg);
    position: relative;
  }

  .tab-strip, .panes {
    display: flex;
    min-width: 0;
  }

  .panes {
    flex: 1;
    min-height: 0;
  }

  .tab-strip {
    background: var(--color-bg-secondary);
  }

  .tab-strip.hidden, .panes.hidden { display: none; }

  .pin, .split {
    display: grid;
    place-items: center;
    border: 0;
    background: transparent;
    color: var(--color-text-secondary);
    cursor: pointer;
    padding: 3px;
  }

  .split { width: 36px; }
  .pin { opacity: 0; }
  .tab:hover .pin, .tab:focus-within .pin, .pinned .pin, .tab:focus-within .tab-close { opacity: 1; }
  .pin:hover, .split:hover, .pinned .pin { color: var(--color-accent); }
  .editor-container.focused, .tab.active { border-top: 2px solid var(--color-accent); }
  .tab.secondary:not(.active) { border-top: 2px solid var(--color-text-secondary); }

  .editor-tabs {
    flex: 1;
    display: flex;
    background-color: var(--color-bg-secondary);
    border-bottom: 1px solid var(--color-border);
    height: var(--editor-tab-height);
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }

  .tab {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 12px;
    height: var(--editor-tab-height);
    background-color: var(--color-bg-secondary);
    border: none;
    border-right: 1px solid var(--color-border);
    color: var(--color-text);
    cursor: pointer;
    user-select: none;
    flex-shrink: 0;
    min-width: 105px;
    max-width: 200px;
    font-size: 13px;
    font-family: inherit;
  }

  .tab:hover .tab-close {
    opacity: 1;
  }

  .tab.active {
    background-color: var(--editor-bg);
    color: var(--color-text);
  }

  .tab:not(.active) { color: var(--color-text-secondary); }

  .tab:hover {
    background-color: var(--color-bg-tertiary);
  }

  .tab.active:hover {
    background-color: var(--editor-bg);
  }

  .tab:hover .tab-close {
    opacity: 1;
  }

  .tab-icon {
    display:flex;
    color: var(--highlight);
    font-size: 14px;
    flex-shrink: 0;
  }

  .tab-label {
    font-size: 13px;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dirty-indicator {
    color: var(--color-accent);
    font-size: 18px;
    line-height: 1;
  }

  .tab-close {
    background: none;
    border: none;
    color: var(--color-text-secondary);
    font-size: 18px;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.2s;
    padding: 0;
    width: 20px;
    height: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .tab-close:hover {
    color: var(--color-text);
    background-color: var(--color-surface-hover);
    border-radius: 3px;
  }

  .tab.active .tab-close {
    opacity: 0.7;
  }

  .editor-container {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    width: 100%;
    height: 100%;
    min-height: 0;
  }

  .save-indicator {
    position: absolute;
    bottom: 8px;
    right: 8px;
    background-color: var(--color-accent);
    color: var(--color-text-on-accent);
    padding: 6px 12px;
    border-radius: 4px;
    font-size: 12px;
    pointer-events: none;
    animation: fadeIn 0.3s;
  }

  @keyframes fadeIn {
    from {
      opacity: 0;
      transform: translateY(10px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .breadcrumbs {
    display: flex;
    align-items: center;
    height: 28px;
    padding: 0 12px;
    background-color: var(--editor-bg);
    border-bottom: 1px solid var(--color-border);
    font-size: 12px;
    color: var(--color-text-secondary);
    overflow: hidden;
  }

  .breadcrumb-item {
    white-space: nowrap;
  }

  .breadcrumb-item.last {
    color: var(--color-text);
    font-weight: 500;
  }

  .breadcrumb-separator {
    margin: 0 6px;
    color: var(--color-text-secondary);
    opacity: 0.5;
  }

  .editor-loading {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    gap: 16px;
  }

  .loading-spinner {
    width: 40px;
    height: 40px;
    border: 3px solid var(--color-border);
    border-top-color: var(--color-accent);
    border-radius: 50%;
    animation: spin 1s linear infinite;
  }

  .editor-loading p {
    color: var(--color-text-secondary);
    font-size: 14px;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  /* Breakpoint glyph margin styles */
  :global(.breakpoint-glyph) {
    background: var(--color-badge-error);
    width: 10px !important;
    height: 10px !important;
    border-radius: 50%;
    margin-left: 4px;
    margin-top: 6px;
  }

  :global(.breakpoint-glyph-disabled) {
    background: var(--color-badge-muted);
    width: 10px !important;
    height: 10px !important;
    border-radius: 50%;
    margin-left: 4px;
    margin-top: 6px;
    opacity: 0.5;
  }
</style>
