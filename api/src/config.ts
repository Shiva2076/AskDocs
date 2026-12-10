const env = process.env;

export const config = {
  port: Number(env.PORT ?? 4000),
  cookieSecure: env.COOKIE_SECURE === 'true',
  db: {
    host: env.DB_HOST ?? 'localhost',
    port: Number(env.DB_PORT ?? 55432),
    database: env.DB_NAME ?? 'askdocs',
    ownerPassword: env.DB_OWNER_PASSWORD ?? 'local-owner',
    appPassword: env.DB_APP_PASSWORD ?? 'local-app',
  },
  llm: {
    apiKey: env.LLM_API_KEY ?? '',
    baseUrl: (env.LLM_BASE_URL ?? 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
    answerModel: env.LLM_ANSWER_MODEL ?? 'openai/gpt-oss-120b',
    checkModel: env.LLM_CHECK_MODEL ?? 'openai/gpt-oss-20b',
  },
  limits: {
    fileBytes: 25 * 1024 * 1024,
    pages: 600,
    documentsPerUser: 100,
    parseMs: 120_000,
    questionChars: 1000,
  },
};
