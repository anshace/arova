import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { researchSources } from "@/db/schema";
import { webFetch } from "@/lib/web-fetch";
import { collectResearchIntake, type ResearchIntakeInput, type ResearchIntakeResult } from "@/lib/research-intake";

export type ResearchSourceRow = typeof researchSources.$inferSelect;
export type CollectInput = ResearchIntakeInput & { fetchImpl?: typeof fetch };

/**
 * Fetches continue through the existing redirect and SSRF policy. The intake
 * stores the canonical final URL. A pasted excerpt is not fetched and its URL
 * remains provenance supplied by the person.
 */
export async function collectResearchSource(input: CollectInput): Promise<ResearchIntakeResult<ResearchSourceRow>> {
  return collectResearchIntake<ResearchSourceRow>(input, {
    findByUrl: async ({ workspaceId, projectId, url }) => {
      const [existing] = await db.select().from(researchSources)
        .where(and(eq(researchSources.workspaceId, workspaceId), eq(researchSources.projectId, projectId), eq(researchSources.url, url))).limit(1);
      return existing;
    },
    fetchSource: url => webFetch(url, { fetchImpl: input.fetchImpl }),
    insert: async values => {
      const [source] = await db.insert(researchSources).values(values).returning();
      return source;
    },
  });
}
