import mongoose from 'mongoose';

const edgeSchema = new mongoose.Schema(
  {
    from: { type: String, required: true },
    to: { type: String, required: true },
    type: { type: String, required: true, enum: ['hard', 'soft'] },
    source: { type: String, required: true, enum: ['code', 'manifest', 'observed'] },
  },
  { _id: false },
);

const graphSnapshotSchema = new mongoose.Schema(
  {
    edges: { type: [edgeSchema], default: [] },
    cycles: { type: [mongoose.Schema.Types.Mixed], default: [] },
    drift: { type: [mongoose.Schema.Types.Mixed], default: [] },
    createdAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false },
);

export const GraphSnapshot =
  mongoose.models.GraphSnapshot ?? mongoose.model('GraphSnapshot', graphSnapshotSchema);
