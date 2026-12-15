// The deployment guide's URLs as the outside world knows them.
//
// smoke.test.mjs checks a served build against these lists, and
// behavior.test.ts checks the lists against the guide's source
// (src/app/deployment/deploymentContent.ts), so a section or a retired id
// added to the guide fails a test until it is listed, and so covered, here.

/**
 * Every section, in the guide's order. The first is the guide's front page.
 * @type {string[]}
 */
export const GUIDE_SECTIONS = [
    "main",
    "docker",
    "production",
    "local-dev",
    "ai-providers",
    "storage",
    "auth",
    "workers",
    "processing",
    "connections",
    "capabilities",
    "operations",
    "vercel",
];

/**
 * The front page is /deployment; each other section is a page at /deployment/<id>.
 * @param {string} section
 */
export const guidePath = section => (section === "main" ? "/deployment" : `/deployment/${section}`);

/**
 * Retired section ids (`/deployment?section=<id>`) and the section each now belongs to.
 * @type {Record<string, string>}
 */
export const LEGACY_SECTIONS = {
    inngest: "workers",
    langchain: "capabilities",
    exa: "capabilities",
    uploadthing: "storage",
    "vercel-blob": "storage",
    ocr: "processing",
    "ocr-azure": "processing",
    "ocr-landing": "processing",
    "ocr-datalab": "processing",
    voice: "processing",
};
