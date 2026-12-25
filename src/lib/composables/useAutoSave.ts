export function useAutoSave(save: (path: string) => Promise<void>) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function cancel(path: string) {
    clearTimeout(timers.get(path));
    timers.delete(path);
  }

  function schedule(path: string, delay: number) {
    cancel(path);
    timers.set(path, setTimeout(() => {
      timers.delete(path);
      void save(path);
    }, delay));
  }

  function clear() {
    for (const path of timers.keys()) cancel(path);
  }

  return { schedule, cancel, clear };
}
