import { buildSearchIndex } from "~/site/shell/search";

// The Chinese search index, written to out/zh-CN/search.json at build time
// and fetched by the search dialog the first time it opens.
export const dynamic = "force-static";

export async function GET() {
    return Response.json(await buildSearchIndex("zh-CN"));
}
