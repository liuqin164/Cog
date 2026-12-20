import Database from 'bun:sqlite';
import { createMemoryKernel } from '../../src/factory.js';
import { createFinalSchema } from '../../src/migrations/v3_7_4/FinalSchema.js';

export interface SchemaFiveEvent {
  eventId: string;
  text: string;
}

export function writeSchemaFiveDatabase(path: string, events: readonly SchemaFiveEvent[] = []): string {
  const db = new Database(path);
  createFinalSchema(db);
  db.close();
  const kernel = createMemoryKernel({ dbPath: path });
  for (const event of events) {
    kernel.eventStore.append({
      eventId: event.eventId,
      streamId: `legacy-${event.eventId}`,
      streamType: 'thread',
      eventType: 'MESSAGE',
      projectId: 'companion-test',
      role: 'user',
      occurredAt: 1,
      payload: { text: event.text },
    });
  }
  kernel.close();
  const reset = new Database(path);
  reset.exec('DELETE FROM _schema_migrations');
  reset.close();
  return path;
}
