import { startupPhase } from '../../stores/startup';
import { initializeSession } from '../../stores/session';
import { toastStore } from '../error-handler';

let connecting: Promise<void> | undefined;

export const startupController = {
  markBooting() {
    startupPhase.transitionTo('Booting');
  },

  markMounted() {
    startupPhase.transitionTo('Mounted');
  },

  markShellReady() {
    startupPhase.transitionTo('ShellReady');
    performance.mark('dscode-shell-ready');
  },

  markError(message: string) {
    startupPhase.setError(message);
    startupPhase.transitionTo('Error');
  },

  initializeSession() {
    if (connecting) return connecting;
    startupPhase.setError(null);
    startupPhase.transitionTo('SessionConnecting');
    startupPhase.transitionTo('SessionInitializing');
    connecting = initializeSession().then(() => {
      startupPhase.transitionTo('SessionReady');
      startupPhase.transitionTo('Ready');
      performance.mark('dscode-session-ready');
    }).catch((error) => {
      this.markError(String(error));
      toastStore.show({ type: 'error', message: `Extension session unavailable: ${error}` });
    }).finally(() => {
      connecting = undefined;
    });
    return connecting;
  },

  retry() {
    return this.initializeSession();
  },
};
