import mongoose from 'mongoose';

export const PHASES = ['IDLE', 'BASELINE', 'INJECT', 'HOLD', 'REVERT', 'RECOVERY', 'DONE', 'ABORTED'];
export const FAULT_TYPES = ['kill', 'overload', 'fault-injection', 'packet-loss'];
export const STATUSES = ['running', 'completed', 'aborted', 'failed'];

const experimentSchema = new mongoose.Schema(
  {
    target: { type: String, required: true },
    faultType: { type: String, required: true, enum: FAULT_TYPES },
    intensity: { type: Number, default: 0.5, min: 0 },
    ttlSec: { type: Number, default: 60, min: 1 },
    durations: {
      baselineSec: { type: Number, min: 0 },
      holdSec: { type: Number, min: 0 },
      recoveryMaxSec: { type: Number, min: 0 },
    },
    phase: { type: String, enum: PHASES, default: 'IDLE' },
    status: { type: String, enum: STATUSES, default: 'running' },
    startedAt: { type: Date },
    endedAt: { type: Date },
    predicted: { type: [String], default: [] },
    observed: { type: [String], default: [] },
  },
  { versionKey: false },
);

export const Experiment = mongoose.models.Experiment ?? mongoose.model('Experiment', experimentSchema);
