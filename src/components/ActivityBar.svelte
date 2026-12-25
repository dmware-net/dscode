<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { Files, Search, GitBranch, PlayCircle, Blocks, Settings, Box } from 'lucide-svelte';
  const icons: Record<string, typeof Files> = {explorer: Files, search: Search, scm: GitBranch, debug: PlayCircle, extensions: Blocks};
  import { listen } from '@tauri-apps/api/event';
  import { activeActivity, type ActivityId } from '../lib/activity-store';
  import { registryCommands } from '../lib/contracts/commands';
  import { WindowEventName, dispatchWindowEvent } from '../lib/contracts/events';

  export let sidebarVisible: boolean;

  interface ActivityBarItem {
    id: string;
    owner: string;
    title: string;
    icon?: string;
    icon_path?: string;
    priority: number;
    badge_count?: number;
    badge_text?: string;
    visible: boolean;
  }

  let activities: ActivityBarItem[] = [];
  let currentActivity: ActivityId = 'explorer';
  let unlistenActivityBarChanged: (() => void) | null = null;

  const unsubscribeActiveActivity = activeActivity.subscribe((activity) => {
    currentActivity = activity;
  });

  async function loadActivityBarItems() {
    try {
      const items = await registryCommands.getActivityBarItems<ActivityBarItem>();
      activities = items;
      console.log('[ActivityBar] Loaded items:', items.length);
    } catch (error) {
      console.error('[ActivityBar] Failed to load items:', error);
    }
  }

  onMount(async () => {
    // Load initial activity bar items
    await loadActivityBarItems();

    // Listen for activity bar changes
    unlistenActivityBarChanged = await listen<ActivityBarItem[]>(
      'activity-bar-items-changed',
      (event) => {
        activities = event.payload;
        console.log('[ActivityBar] Items updated:', event.payload.length);
      }
    );
  });

  onDestroy(() => {
    unsubscribeActiveActivity();
    if (unlistenActivityBarChanged) {
      unlistenActivityBarChanged();
    }
  });

  function handleClick(id: string) {
    // Extensions opens as modal/overlay
    if (id === 'extensions') {
      dispatchWindowEvent(WindowEventName.openExtensions);
      return;
    }

    if (currentActivity === id) {
      sidebarVisible = !sidebarVisible;
    } else {
      activeActivity.set(id as ActivityId);
      sidebarVisible = true;
    }
  }

  function handleSettingsClick() {
    dispatchWindowEvent(WindowEventName.openSettings);
  }
</script>

<div class="activity-bar" role="navigation" aria-label="Activity bar">
  {#each activities as activity}
    <button
      class="activity-item"
      class:active={sidebarVisible && currentActivity === activity.id}
      on:click={() => handleClick(activity.id)}
      title={activity.title}
      aria-label={activity.title}
      aria-pressed={sidebarVisible && currentActivity === activity.id}
    >
      {#if !icons[activity.id] && activity.icon}
        <span class="icon">{activity.icon}</span>
      {:else}
        <svelte:component this={icons[activity.id] ?? Box} size={21} strokeWidth={1.65} />
      {/if}
      {#if activity.badge_count || activity.badge_text}
        <span class="badge">
          {activity.badge_text || activity.badge_count}
        </span>
      {/if}
    </button>
  {/each}

  <div class="spacer"></div>

  <button
    class="activity-item"
    title="Settings"
    on:click={handleSettingsClick}
    aria-label="Settings"
  >
    <Settings size={21} strokeWidth={1.65} />
  </button>
</div>

<style>
  .activity-bar {
    flex: 0 0 var(--activity-bar-width);
    border-right: 1px solid var(--color-border);
    background-color: var(--activity-bar-bg);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 10px 0;
    gap: 6px;
  }

  .activity-item {
    width: 38px;
    height: 38px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: none;
    color: var(--color-text-secondary);
    cursor: pointer;
    position: relative;
  }

  .activity-item:hover {
    color: var(--color-text);
    background-color: var(--activity-bar-item-hover);
  }

  .activity-item.active {
    color: var(--highlight);
    background: color-mix(in srgb, var(--color-accent) 17%, transparent);
  }

  .activity-item.active::before {
    content: '';
    position: absolute;
    left: -7px;
    top: 8px;
    bottom: 8px;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--highlight);
  }

  .icon {
    font-size: 24px;
  }

  .badge {
    position: absolute;
    top: 8px;
    right: 8px;
    background-color: var(--color-accent);
    color: var(--color-text-on-accent);
    font-size: 10px;
    font-weight: bold;
    min-width: 16px;
    height: 16px;
    border-radius: 8px;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 4px;
    box-shadow: var(--shadow-md);
  }

  .spacer {
    flex: 1;
  }
</style>
