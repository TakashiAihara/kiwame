export type OutlineDocMeta = {
  id: string;
  title: string;
  parentDocumentId: string | null;
  collectionId: string | null;
  updatedAt: string | null;
};

export type OutlineDocInfo = OutlineDocMeta & {
  text: string;
};

export class OutlineApi {
  constructor(
    private baseUrl: string,
    private apiKey: string,
  ) {}

  private async call<T>(method: string, payload: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${this.baseUrl}/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Outline ${method} failed: HTTP ${res.status} ${body.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  async listDocuments(collectionId: string): Promise<OutlineDocMeta[]> {
    const out: OutlineDocMeta[] = [];
    let offset = 0;
    for (;;) {
      const page = await this.call<{
        data: OutlineDocMeta[];
        pagination?: { nextPath?: string | null };
      }>("documents.list", {
        collectionId,
        limit: 100,
        offset,
        filterArchived: false,
      });
      out.push(...page.data);
      if (!page.data.length || !page.pagination?.nextPath) break;
      offset += page.data.length;
    }
    return out;
  }

  async documentInfo(id: string): Promise<OutlineDocInfo> {
    const res = await this.call<{ data: OutlineDocInfo }>("documents.info", { id });
    return res.data;
  }
}
