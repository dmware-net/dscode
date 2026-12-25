import {
  restoreWorkspaceState,
  cacheWorkspaceState,
} from '../preload';
import { enableWindowPersistence } from '../window-persistence';
import { WindowEventName } from '../contracts/events';
import { get } from 'svelte/store';
import { tick } from 'svelte';
import { editorStore } from '../../stores/editor';

type ComponentRef = any;

export interface AppShellState {
  sidebarVisible: boolean;
  panelVisible: boolean;
  commandPaletteVisible: boolean;
  quickOpenVisible: boolean;
  metricsVisible: boolean;
  galleryVisible: boolean;
  settingsVisible: boolean;
  sidebarWidth: number;
  panelHeight: number;
  componentsLoaded: boolean;
  CommandPalette: ComponentRef | null;
  QuickOpen: ComponentRef | null;
  ResourceMetrics: ComponentRef | null;
  ExtensionGallery: ComponentRef | null;
  SettingsModal: ComponentRef | null;
}

type ShellStateGetter = () => AppShellState;
type ShellStateSetter = (nextState: AppShellState) => void;
type OverlayVisibilityKey =
  | 'commandPaletteVisible'
  | 'quickOpenVisible'
  | 'metricsVisible'
  | 'galleryVisible'
  | 'settingsVisible';

interface AppShellControllerOptions {
  getState: ShellStateGetter;
  setState: ShellStateSetter;
}

const MIN_SIDEBAR_WIDTH = 150;
const MAX_SIDEBAR_WIDTH = 600;
const MIN_PANEL_HEIGHT = 100;
const MAX_PANEL_HEIGHT = 600;

export function createDefaultAppShellState(): AppShellState {
  return {
    sidebarVisible: false,
    panelVisible: false,
    commandPaletteVisible: false,
    quickOpenVisible: false,
    metricsVisible: false,
    galleryVisible: false,
    settingsVisible: false,
    sidebarWidth: 250,
    panelHeight: 200,
    componentsLoaded: false,
    CommandPalette: null,
    QuickOpen: null,
    ResourceMetrics: null,
    ExtensionGallery: null,
    SettingsModal: null,
  };
}

export function createAppShellController({
  getState,
  setState,
}: AppShellControllerOptions) {
  let cacheTimer: number | undefined;

  const updateState = (updater: (current: AppShellState) => AppShellState) => {
    const previous = getState();
    const next = updater(previous);
    setState(next);
    if (
      next.sidebarVisible !== previous.sidebarVisible || next.panelVisible !== previous.panelVisible ||
      next.sidebarWidth !== previous.sidebarWidth || next.panelHeight !== previous.panelHeight
    ) {
      window.clearTimeout(cacheTimer);
      cacheTimer = window.setTimeout(cacheCurrentWorkspaceState, 150);
    }
  };

  const setOverlayVisibility = (key: OverlayVisibilityKey, visible: boolean) => {
    updateState((state) => ({ ...state, [key]: visible }));
  };

  const clampSidebarWidth = (width: number) =>
    Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, width));

  const clampPanelHeight = (height: number) =>
    Math.max(MIN_PANEL_HEIGHT, Math.min(MAX_PANEL_HEIGHT, height));

  const persistDimensions = (state: AppShellState) => {
    if (typeof localStorage === 'undefined') {
      return;
    }

    localStorage.setItem('sidebarWidth', state.sidebarWidth.toString());
    localStorage.setItem('panelHeight', state.panelHeight.toString());
  };

  const loadPersistedDimensions = () => {
    if (typeof localStorage === 'undefined') {
      return;
    }

    const savedSidebarWidth = localStorage.getItem('sidebarWidth');
    const savedPanelHeight = localStorage.getItem('panelHeight');

    updateState((state) => ({
      ...state,
      sidebarWidth: savedSidebarWidth
        ? clampSidebarWidth(parseInt(savedSidebarWidth, 10))
        : state.sidebarWidth,
      panelHeight: savedPanelHeight
        ? clampPanelHeight(parseInt(savedPanelHeight, 10))
        : state.panelHeight,
    }));
  };

  const applyCachedWorkspaceState = () => {
    const cachedState = restoreWorkspaceState();
    if (!cachedState) {
      return;
    }

    updateState((state) => ({
      ...state,
      sidebarWidth: clampSidebarWidth(cachedState.sidebarWidth || state.sidebarWidth),
      panelHeight: clampPanelHeight(cachedState.panelHeight || state.panelHeight),
      sidebarVisible: cachedState.sidebarVisible ?? state.sidebarVisible,
      panelVisible: cachedState.panelVisible ?? state.panelVisible,
    }));
  };

  const cacheCurrentWorkspaceState = () => {
    const state = getState();
    persistDimensions(state);
    cacheWorkspaceState({
      sidebarWidth: state.sidebarWidth,
      panelHeight: state.panelHeight,
      sidebarVisible: state.sidebarVisible,
      panelVisible: state.panelVisible,
    });
  };

  const loaders = {
    CommandPalette: () => import('../../components/CommandPalette.svelte'),
    QuickOpen: () => import('../../components/QuickOpen.svelte'),
    ResourceMetrics: () => import('../../components/ResourceMetrics.svelte'),
    ExtensionGallery: () => import('../../components/ExtensionGallery.svelte'),
    SettingsModal: () => import('../../components/SettingsModal.svelte'),
  };

  async function loadOverlay(key: keyof typeof loaders) {
    if (getState()[key]) return;
    const component = await loaders[key]();
    updateState((state) => ({ ...state, [key]: component.default, componentsLoaded: true }));
  }

  async function showCommandPalette() {
    void loadOverlay('CommandPalette');
    updateState((state) => ({
      ...state,
      commandPaletteVisible: true,
      quickOpenVisible: false,
    }));
  }

  async function showQuickOpen() {
    void loadOverlay('QuickOpen');
    updateState((state) => ({
      ...state,
      quickOpenVisible: true,
      commandPaletteVisible: false,
    }));
  }

  async function showSymbolSearch() {
    updateState((state) => ({
      ...state,
      commandPaletteVisible: false,
      quickOpenVisible: false,
    }));
    await tick();
    const editor = get(editorStore).monacoInstance;
    if (!editor?.getModel()) return;
    editor.focus();
    await editor.getAction('editor.action.quickOutline')?.run();
  }

  async function toggleMetrics() {
    void loadOverlay('ResourceMetrics');
    updateState((state) => ({
      ...state,
      metricsVisible: !state.metricsVisible,
    }));
  }

  async function openExtensions() {
    void loadOverlay('ExtensionGallery');
    setOverlayVisibility('galleryVisible', true);
  }

  async function openSettings() {
    void loadOverlay('SettingsModal');
    setOverlayVisibility('settingsVisible', true);
  }

  function toggleSidebar() {
    updateState((state) => ({
      ...state,
      sidebarVisible: !state.sidebarVisible,
    }));
  }

  function togglePanel() {
    updateState((state) => ({
      ...state,
      panelVisible: !state.panelVisible,
    }));
  }

  function handleSidebarEvent() {
    toggleSidebar();
  }

  function handlePanelEvent() {
    togglePanel();
  }

  function revealSidebar() {
    updateState((state) => ({ ...state, sidebarVisible: true }));
  }

  function resizeSidebar(delta: number) {
    updateState((state) => {
      const nextState = {
        ...state,
        sidebarWidth: clampSidebarWidth(state.sidebarWidth + delta),
      };
      return nextState;
    });
  }

  function resizePanel(delta: number) {
    updateState((state) => {
      const nextState = {
        ...state,
        panelHeight: clampPanelHeight(state.panelHeight - delta),
      };
      return nextState;
    });
  }

  function initialize() {
    window.addEventListener(WindowEventName.toggleSidebar, handleSidebarEvent);
    window.addEventListener(WindowEventName.togglePanel, handlePanelEvent);
    window.addEventListener(WindowEventName.showCommandPalette, showCommandPalette);
    window.addEventListener(WindowEventName.showQuickOpen, showQuickOpen);
    window.addEventListener(WindowEventName.showSymbolSearch, showSymbolSearch);
    window.addEventListener(WindowEventName.toggleResourceMetrics, toggleMetrics);
    window.addEventListener(WindowEventName.openExtensions, openExtensions);
    window.addEventListener(WindowEventName.openSettings, openSettings);
    window.addEventListener(WindowEventName.focusExplorer, revealSidebar);
    window.addEventListener(WindowEventName.focusSearch, revealSidebar);
    window.addEventListener(WindowEventName.focusGit, revealSidebar);

    enableWindowPersistence().catch((error) => {
      console.error('Failed to enable window persistence:', error);
    });

    loadPersistedDimensions();
    applyCachedWorkspaceState();

    window.addEventListener('pagehide', cacheCurrentWorkspaceState);
  }

  function destroy() {
    window.removeEventListener(WindowEventName.toggleSidebar, handleSidebarEvent);
    window.removeEventListener(WindowEventName.togglePanel, handlePanelEvent);
    window.removeEventListener(WindowEventName.showCommandPalette, showCommandPalette);
    window.removeEventListener(WindowEventName.showQuickOpen, showQuickOpen);
    window.removeEventListener(WindowEventName.showSymbolSearch, showSymbolSearch);
    window.removeEventListener(WindowEventName.toggleResourceMetrics, toggleMetrics);
    window.removeEventListener(WindowEventName.openExtensions, openExtensions);
    window.removeEventListener(WindowEventName.openSettings, openSettings);
    window.removeEventListener(WindowEventName.focusExplorer, revealSidebar);
    window.removeEventListener(WindowEventName.focusSearch, revealSidebar);
    window.removeEventListener(WindowEventName.focusGit, revealSidebar);

    window.removeEventListener('pagehide', cacheCurrentWorkspaceState);
    window.clearTimeout(cacheTimer);
    cacheCurrentWorkspaceState();
  }

  return {
    initialize,
    destroy,
    resizeSidebar,
    resizePanel,
    setOverlayVisibility,
  };
}
