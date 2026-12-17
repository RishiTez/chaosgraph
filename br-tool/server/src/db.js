import mongoose from 'mongoose';

export async function connectDb(config) {
  if (!config.mongoUri) {
    throw new Error('MONGO_URI is not set. Set it to a MongoDB connection string (see .env.example).');
  }
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
