import { app } from './app.ts';
import { config } from './config.ts';
import { migrate, pool } from './db.ts';
import { enqueue } from './documents.ts';
import { loadModel } from './embed.ts';
import { llmReady } from './llm.ts';

const unfinished = await migrate();
await loadModel();
const server = app.listen(config.port, () => {
  console.log(`API listening on ${config.port}`);
  if (!llmReady()) console.warn('LLM_API_KEY is not set: uploads work, questions will not.');
});
for (const { userId, versionId } of unfinished) enqueue(userId, versionId);

const stop = () => server.close(() => void pool.end().then(() => process.exit(0)));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
