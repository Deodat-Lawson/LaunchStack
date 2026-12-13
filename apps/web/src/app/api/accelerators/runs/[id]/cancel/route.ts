import { cancelAcceleratorRun } from "~/server/accelerators/service";

import { acceleratorRequest } from "../../../_http";

type Params = { params: Promise<{ id: string }> };

/** Stops a scoring run; results saved before then are kept. */
export async function POST(request: Request, { params }: Params) {
    return acceleratorRequest(request, "documents.edit", async member => ({
        run: await cancelAcceleratorRun(member, (await params).id),
    }));
}
