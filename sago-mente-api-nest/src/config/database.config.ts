import { ConfigService } from '@nestjs/config';
import type { MongooseModuleFactoryOptions } from '@nestjs/mongoose';
import type { Env } from './env.schema';

/**
 * Mongoose connection factory. `dbName` is ALWAYS passed explicitly (§2 P0).
 * The backend's index-repair routines (rating + marketing email-event) are NOT
 * ported here — they move with their owning modules (ratings, marketing) so the
 * repair stays next to the schema it repairs.
 */
export function mongooseFactory(
  config: ConfigService<Env, true>,
): MongooseModuleFactoryOptions {
  return {
    uri: config.get('MONGODB_URI', { infer: true }),
    dbName: config.get('MONGODB_DB_NAME', { infer: true }),
  };
}
