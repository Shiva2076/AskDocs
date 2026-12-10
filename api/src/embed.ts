import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

/**
 * Embeddings run in this process, so building the search index never sends a
 * document anywhere. The model is multilingual because we don't know what
 * language people's documents are in.
 */
const MODEL = 'Xenova/multilingual-e5-small';
/** Small, so a question asked during an upload waits for one short batch at most. */
const BATCH = 4;

env.cacheDir = process.env.MODEL_DIR ?? './.models';

let loading: Promise<FeatureExtractionPipeline> | undefined;
export const loadModel = () => (loading ??= pipeline('feature-extraction', MODEL, { dtype: 'q8' }));

// E5 is trained with these prefixes and retrieves noticeably worse without them.
export async function embed(
  texts: string[], kind: 'query' | 'passage', onProgress?: (done: number) => Promise<void>,
): Promise<number[][]> {
  const model = await loadModel();
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH).map((t) => `${kind}: ${t}`);
    const output = await model(batch, { pooling: 'mean', normalize: true });
    vectors.push(...(output.tolist() as number[][]));
    await onProgress?.(vectors.length / texts.length);
  }
  return vectors;
}

export const toVector = (values: number[]) => `[${values.join(',')}]`;
