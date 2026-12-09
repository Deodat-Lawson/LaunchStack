import { loadAcceleratorRun } from "~/server/accelerators/service";

import { acceleratorRequest } from "../../_http";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
    return acceleratorRequest(request, "documents.read", async member => ({
        run: await loadAcceleratorRun(member, (await params).id),
    }));
}
