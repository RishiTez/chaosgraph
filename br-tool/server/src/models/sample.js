import mongoose from 'mongoose';
import { PHASES } from './experiment.js';

const sampleSchema = new mongoose.Schema(
  {
    experimentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Experiment', required: true },
    phase: { type: String, required: true, enum: PHASES },
    service: { type: String, required: true },
    t: { type: Date, required: true },
    state: { type: String, required: true, enum: ['HEALTHY', 'DEGRADED', 'DOWN'] },
    errorRate: { type: Number, default: 0, min: 0, max: 1 },
    p95Ms: { type: Number, default: 0, min: 0 },
  },
  { versionKey: false },
);

sampleSchema.index({ experimentId: 1, t: 1 });

export const Sample = mongoose.models.Sample ?? mongoose.model('Sample', sampleSchema);
