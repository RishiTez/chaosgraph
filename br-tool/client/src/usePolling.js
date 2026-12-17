const TERMINAL_PHASES = ['DONE', 'ABORTED'];

export const isTerminal = (experiment) => TERMINAL_PHASES.includes(experiment?.phase);

// Polls fetchExperiment(id) every intervalMs until the experiment reaches DONE or ABORTED.
// Pass id = null to stay idle. React must be loaded as the global UMD build.
export function usePolling(id, fetchExperiment, intervalMs = 1000) {
  const { useState, useEffect } = globalThis.React;
  const [state, setState] = useState({ data: null, error: null });
  useEffect(() => {
    if (id == null) return undefined;
    let cancelled = false;
    let timer = null;
    const tick = async () => {
      let stop = false;
      try {
        const data = await fetchExperiment(id);
        if (cancelled) return;
        setState({ data, error: null });
        stop = isTerminal(data);
      } catch (error) {
        if (cancelled) return;
        setState((prev) => ({ ...prev, error }));
      }
      if (!stop && !cancelled) timer = setTimeout(tick, intervalMs);
    };
    tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, fetchExperiment, intervalMs]);
  return state;
}
