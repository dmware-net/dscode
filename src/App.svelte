<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import ActivityBar from './components/ActivityBar.svelte';
  import WorkbenchBar from './components/WorkbenchBar.svelte';
  import { WindowEventName } from './lib/contracts/events';
  import Sidebar from './components/Sidebar.svelte';
  import EditorArea from './components/EditorArea.svelte';
  import PanelArea from './components/PanelArea.svelte';
  import StatusBar from './components/StatusBar.svelte';
  import ResizeHandle from './components/ResizeHandle.svelte';
  import { settingsStore } from './lib/settings-store';
  import './lib/keybinding-manager';
  import ToastContainer from './components/ToastContainer.svelte';
  import WindowPromptModal from './components/WindowPromptModal.svelte';
  import QuickPickModal from './components/QuickPickModal.svelte';
  import InputBoxModal from './components/InputBoxModal.svelte';
  import LocalInputBoxModal from './components/LocalInputBoxModal.svelte';
  import DiffViewerOverlay from './components/DiffViewerOverlay.svelte';
  import ErrorOverlay from './components/ErrorOverlay.svelte';
  import { windowPromptStore, localInputBoxStore } from './stores/windowPrompt';
  import { diffStore } from './stores/diffViewer';
  import { quickPickStore } from './stores/quickPick';
  import { inputBoxStore } from './stores/inputBox';
  import { appErrorStore, setAppError } from './stores/appError';
  import { createAppShellController, createDefaultAppShellState } from './lib/app-shell/controller';
  import { workspaceStore } from './stores/workspace';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { startupPhase } from './stores/startup';
  import { startupController } from './lib/startup/controller';
  import { cleanupSession } from './stores/session';
  import { startRecovery } from './lib/recovery';
  import { toastStore } from './lib/error-handler';
  import { updateSplashVisibility } from './lib/startup/splash';

  $: theme = $settingsStore.theme.colorTheme;

  $: {
    const rootPath = $workspaceStore.rootPath;
    if (rootPath) {
      const folderName = rootPath.split(/[\\/]/).pop() || rootPath;
      const title = `${folderName} - DSCode`;
      document.title = title;
      try {
        getCurrentWindow().setTitle(title).catch(() => {});
      } catch {
        // Not running in Tauri context (e.g. browser dev, webview race)
      }
    } else {
      document.title = 'DSCode';
      try {
        getCurrentWindow().setTitle('DSCode').catch(() => {});
      } catch {
        // Not running in Tauri context
      }
    }
  }

  import { listenForDebugEvents } from './lib/debug-session';
  import { keybindingManager } from './lib/keybinding-manager';

  let shellState = createDefaultAppShellState();
  let panelMounted = false;
  let panelMaximized = false;
  let clowd = false;
  let clowdWidth = 354;
  let viewport = window.innerWidth;
  let wasOpen = false;
  let wasCompact = false;
  $: arrangePanels(clowd, shellState.sidebarVisible, viewport < 1000);

  function arrangePanels(open: boolean, sidebar: boolean, compact: boolean) {
    if (compact && open && sidebar) {
      if (!wasOpen || !wasCompact) shellState.sidebarVisible = false;
      else clowd = false;
    }
    wasOpen = clowd;
    wasCompact = compact;
  }
  let companion: Promise<typeof import('./components/Clowd.svelte')> | undefined;
  $: if (clowd && !companion) companion = import('./components/Clowd.svelte');
  $: if (shellState.panelVisible) panelMounted = true;

  // Drive splash screen visibility from the startup state machine
  $: updateSplashVisibility($startupPhase);

  const appShellController = createAppShellController({
    getState: () => shellState,
    setState: (nextState) => {
      shellState = nextState;
    },
  });

  function handleSidebarResize(event: CustomEvent) {
    appShellController.resizeSidebar(event.detail.delta);
  }

  function handlePanelResize(event: CustomEvent) {
    appShellController.resizePanel(event.detail.delta);
  }

  onMount(() => {
    startupController.markMounted();
    startupController.markShellReady();
    startupController.initializeSession();
    const debugEvents = listenForDebugEvents().catch(error => console.warn('Debug events unavailable', error));
    const recovery = startRecovery().catch((error) => {
      toastStore.show({ type: 'error', message: `Session recovery unavailable: ${error}` });
    });
    appShellController.initialize();
    const openClowd = () => { clowd = true; };
    window.addEventListener(WindowEventName.openClowd, openClowd);

    const handleWindowError = (event: ErrorEvent) => {
      setAppError(event.error ?? new Error(event.message));
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      setAppError(event.reason);
    };

    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    return () => {
      void debugEvents.then(stop => stop?.());
      window.removeEventListener(WindowEventName.openClowd, openClowd);
      void recovery.then((stop) => stop?.());
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  });

  onDestroy(() => {
    cleanupSession();
    keybindingManager.destroy();
    appShellController.destroy();
  });
</script>

<svelte:window bind:innerWidth={viewport} />
<main class="app theme-{theme}">
  <WorkbenchBar sidebar={shellState.sidebarVisible} panel={shellState.panelVisible} bind:clowd />
  <div class="layout">
    <ActivityBar bind:sidebarVisible={shellState.sidebarVisible} />

    {#if shellState.sidebarVisible}
      <div
        class="sidebar-container"
        data-command-focus="sidebar"
        style="width: {shellState.sidebarWidth}px;"
      >
        <Sidebar />
      </div>
      <ResizeHandle direction="horizontal" on:resize={handleSidebarResize} />
    {/if}

    <div class="main-content">
      <div class="editor-container" class:concealed={shellState.panelVisible && panelMaximized} data-command-focus="editor">
        <EditorArea />
      </div>

      {#if shellState.panelVisible && !panelMaximized}
        <ResizeHandle direction="vertical" on:resize={handlePanelResize} />
      {/if}
      {#if panelMounted}
        <div
          class="panel-container"
          class:concealed={!shellState.panelVisible}
          data-command-focus="panel"
          style:height={panelMaximized ? '100%' : `${shellState.panelHeight}px`}
        >
          <PanelArea visible={shellState.panelVisible} bind:maximized={panelMaximized} />
        </div>
      {/if}
    </div>
    {#if companion}
      {#if clowd}
        <ResizeHandle direction="horizontal" on:resize={event => clowdWidth = Math.max(290, Math.min(660, clowdWidth - event.detail.delta))} />
      {/if}
      <div class="companion" hidden={!clowd} style:width={`${clowdWidth}px`}>
        {#await companion}
          <p>Opening Clowd…</p>
        {:then module}
          <svelte:component this={module.default} visible={clowd} onClose={() => clowd = false} />
        {:catch}
          <p>Unable to load Clowd. Reload DSCode to try again.</p>
        {/await}
      </div>
    {/if}
  </div>

  <StatusBar />

  <ToastContainer />

  {#if $windowPromptStore}
    <WindowPromptModal prompt={$windowPromptStore} />
  {/if}

  {#if $quickPickStore}
    <QuickPickModal request={$quickPickStore} />
  {/if}

  {#if $inputBoxStore}
    <InputBoxModal request={$inputBoxStore} />
  {/if}

  {#if $localInputBoxStore}
    <LocalInputBoxModal request={$localInputBoxStore} />
  {/if}

  {#if $diffStore}
    <DiffViewerOverlay />
  {/if}

  {#if $appErrorStore}
    <ErrorOverlay error={$appErrorStore} />
  {/if}

  {#if shellState.componentsLoaded}
    <svelte:component
      this={shellState.CommandPalette}
      visible={shellState.commandPaletteVisible}
      onClose={() => appShellController.setOverlayVisibility('commandPaletteVisible', false)}
    />

    <svelte:component
      this={shellState.QuickOpen}
      visible={shellState.quickOpenVisible}
      onClose={() => appShellController.setOverlayVisibility('quickOpenVisible', false)}
    />

    <svelte:component
      this={shellState.ExtensionGallery}
      visible={shellState.galleryVisible}
      onClose={() => appShellController.setOverlayVisibility('galleryVisible', false)}
    />

    <svelte:component
      this={shellState.SettingsModal}
      visible={shellState.settingsVisible}
      onClose={() => appShellController.setOverlayVisibility('settingsVisible', false)}
    />

    <svelte:component this={shellState.ResourceMetrics} bind:visible={shellState.metricsVisible} />
  {/if}
</main>

<style>
  .main-content > .concealed { display: none; }
  .companion {
    max-width: min(48vw, 660px);
    flex-shrink: 0;
    background: var(--color-bg-secondary);
    border-left: 1px solid var(--color-border);
  }
  .companion > p { padding:16px; }
  .layout:has(.companion:not([hidden])) .sidebar-container { max-width: 25vw; }
  .layout:has(.sidebar-container) .companion { max-width: min(36vw, 660px); }
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    width: 100vw;
    background-color: var(--color-bg);
  }

  .layout {
    display: flex;
    flex: 1;
    overflow: hidden;
  }

  .sidebar-container {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .main-content {
    display: flex;
    flex-direction: column;
    flex: 1;
    overflow: hidden;
  }

  .editor-container {
    flex: 1;
    overflow: hidden;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .panel-container {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
</style>
