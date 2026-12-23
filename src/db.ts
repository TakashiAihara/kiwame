import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const MIGRATIONS: string[] = [
  `
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  feed TEXT NOT NULL,
  title TEXT NOT NULL,
  period_label TEXT,
  period_start TEXT,
  period_end TEXT,
  source TEXT NOT NULL DEFAULT 'cli',
  outline_doc_id TEXT,
  generated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_feed ON documents(feed);
CREATE INDEX IF NOT EXISTS idx_documents_period_end ON documents(period_end);

CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  topic_key TEXT NOT NULL,
  heading TEXT NOT NULL,
  category TEXT,
  summary TEXT,
  body_md TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(document_id, topic_key)
);
CREATE INDEX IF NOT EXISTS idx_topics_document ON topics(document_id, position);

CREATE TABLE IF NOT EXISTS topic_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  title TEXT,
  url TEXT,
  kind TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_topic_sources_topic ON topic_sources(topic_id);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT,
  description TEXT,
  kind TEXT,
  section TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_items_document ON items(document_id, position);

CREATE TABLE IF NOT EXISTS page_requests (
  link TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS triage (
  topic_id INTEGER PRIMARY KEY REFERENCES topics(id) ON DELETE CASCADE,
  interest INTEGER CHECK (interest BETWEEN 1 AND 5),
  task_flag INTEGER NOT NULL DEFAULT 0,
  comment TEXT,
  read_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS topic_tags (
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (topic_id, tag)
);

CREATE TABLE IF NOT EXISTS suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  answer TEXT,
  status TEXT NOT NULL DEFAULT 'candidate',
  payload TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_suggestions_topic ON suggestions(topic_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ingest_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  document_id TEXT,
  status TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
`,
];

function addColumn(db: Database, table: string, definition: string): void {
  const columns = db.query<{ name: string }, []>(`PRAGMA table_info(${table})`).all();
  if (!columns.some((c) => c.name === definition.split(" ")[0])) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  }
}

export function openDb(path: string): Database {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  for (const sql of MIGRATIONS) {
    db.exec(sql);
  }
  addColumn(db, "topics", "page TEXT");
  addColumn(db, "documents", "fetched TEXT");
  addColumn(db, "items", "via TEXT");
  addColumn(db, "items", "entry TEXT");
  return db;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function todayInJapan(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(new Date());
}
