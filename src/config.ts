export type Config = {
  databasePath: string;
  port: number;
  apiToken: string | null;
  outlineApiUrl: string;
  outlineApiKey: string | null;
  outlineWebUrl: string | null;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number.parseInt(env.PORT ?? "3000", 10);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`invalid PORT: ${env.PORT}`);
  }
  return {
    databasePath: env.DATABASE_PATH ?? "data/kiwame.db",
    port,
    apiToken: env.KIWAME_API_TOKEN || null,
    outlineApiUrl: env.OUTLINE_API_URL ?? "https://outline.takashiaihara.site/api",
    outlineApiKey: env.OUTLINE_API_KEY || env.OUTLINE_HOME_API_KEY || null,
    outlineWebUrl: env.OUTLINE_WEB_URL || null,
  };
}
