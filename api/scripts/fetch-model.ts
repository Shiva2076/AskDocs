// Run while building the Docker image, so the running app needs no download.
import { embed } from '../src/embed.ts';

const [vector] = await embed(['hello'], 'query');
console.log(`Embedding model ready (${vector!.length} dimensions).`);
