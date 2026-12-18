/**
 * API / model fault names -> the name core (faultToState) and the services' /chaos use.
 * Shared by the experiment runner and the MCP server so their predictions cannot diverge.
 */
export const FAULT_NAMES = Object.freeze({
  kill: 'kill',
  overload: 'overload',
  'fault-injection': 'fault',
  'packet-loss': 'packetLoss',
});

/** Intensity used when a request gives none (kill ignores it). */
export const defaultIntensity = (faultType) => (faultType === 'kill' ? 1 : 0.5);
