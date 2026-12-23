import { OutlineApi, type OutlineDocInfo, type OutlineDocMeta } from "./outline.ts";
import { detectFormat, parseOutlineDocument } from "./parse-outline.ts";
import type { MarkdownDigestInput } from "./schema.ts";

export const IMPORT_COLLECTIONS = [
  { id: "5e6fd328-937c-4899-b945-55944f953ddb", name: "個人開発・技術の実践" },
  { id: "cbfa2269-3906-407a-83be-17b27c747c4a", name: "X ナレッジ" },
  { id: "923bb3e4-6a64-48b5-9d2f-dc14dcec58fb", name: "Discover ダイジェスト" },
] as const;

export type ImportCandidate = {
  outlineDocId: string;
  title: string;
  collection: string;
  digest: MarkdownDigestInput;
  // 管理データ "次回の起点" crawl cursor carried over from the Outline doc;
  // the newest value per feed becomes that feed's cursor setting.
  next_since?: string | undefined;
};

export type ImportSkip = {
  outlineDocId: string;
  title: string;
  collection: string;
  reason: string;
};

export type ImportPlan = {
  candidates: ImportCandidate[];
  skipped: ImportSkip[];
};

const CONCURRENCY = 4;

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

function toRef(info: OutlineDocInfo) {
  return {
    id: info.id,
    title: info.title,
    text: info.text ?? "",
    updatedAt: info.updatedAt ?? undefined,
  };
}

// Fetches every parent doc in the import collections plus the children needed
// to parse them, and converts each digest-shaped document into an ingest
// payload. Children are only fetched when the parent format needs them:
// 見かけたもの items lists for standard digests, or all children when the
// parent itself is not a digest (weekly batch review docs).
export async function buildImportPlan(
  api: OutlineApi,
  opts: { collections?: readonly string[]; limit?: number } = {},
): Promise<ImportPlan> {
  const collectionIds = opts.collections ?? IMPORT_COLLECTIONS.map((c) => c.id);
  const nameOf = new Map<string, string>(IMPORT_COLLECTIONS.map((c) => [c.id, c.name]));

  const parents: { meta: OutlineDocMeta; collection: string }[] = [];
  const childrenByParent = new Map<string, { meta: OutlineDocMeta; collection: string }[]>();
  for (const collectionId of collectionIds) {
    const docs = await api.listDocuments(collectionId);
    const collection = nameOf.get(collectionId) ?? collectionId;
    for (const meta of docs) {
      if (meta.parentDocumentId) {
        const list = childrenByParent.get(meta.parentDocumentId) ?? [];
        list.push({ meta, collection });
        childrenByParent.set(meta.parentDocumentId, list);
      } else {
        parents.push({ meta, collection });
      }
    }
  }
  const limited = opts.limit ? parents.slice(0, opts.limit) : parents;

  const parentInfos = await mapLimit(limited, CONCURRENCY, ({ meta }) => api.documentInfo(meta.id));

  const plan: ImportPlan = { candidates: [], skipped: [] };

  await mapLimit(parentInfos, CONCURRENCY, async (info, idx) => {
    const { collection } = limited[idx]!;
    const childrenMeta = childrenByParent.get(info.id) ?? [];
    const parentRef = toRef(info);
    const format = detectFormat(parentRef.text);
    const wanted =
      format === "standard"
        ? childrenMeta.filter(({ meta }) => meta.title.startsWith("見かけたもの"))
        : format === null
          ? childrenMeta
          : [];
    const childInfos = await mapLimit(wanted, CONCURRENCY, ({ meta }) => api.documentInfo(meta.id));
    const children = childInfos.map(toRef);
    const outcome = parseOutlineDocument(parentRef, children);
    if (outcome.kind === "skip") {
      plan.skipped.push({
        outlineDocId: info.id,
        title: info.title,
        collection,
        reason: outcome.reason,
      });
      return;
    }
    const digest = outcome.digest;
    const payload: MarkdownDigestInput = {
      id: info.id,
      feed: digest.feed,
      title: digest.title,
      source: "outline-import",
      outline_doc_id: info.id,
      topics: digest.topics,
      items: digest.items,
    };
    if (digest.period) payload.period = digest.period;
    if (digest.generated_at) payload.generated_at = digest.generated_at;
    plan.candidates.push({
      outlineDocId: info.id,
      title: info.title,
      collection,
      digest: payload,
      next_since: digest.next_since,
    });
  });

  return plan;
}
