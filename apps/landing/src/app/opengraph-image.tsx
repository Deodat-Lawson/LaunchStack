import { ImageResponse } from "next/og";
import { ogFonts } from "./_components/og-fonts";
import { OgMark } from "./_components/og-mark";

// Rendered once by `next build` and written to out/ as a PNG: the site is a
// static export, so there is no runtime to draw it per request.
export const dynamic = "force-static";
export const alt =
    "Launchstack — The AI workspace that knows your startup. For startup founders and small teams.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function OGImage() {
    return new ImageResponse(
        (
            <div
                style={{
                    height: "100%",
                    width: "100%",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    padding: "65px 75px",
                    background: "#09070f",
                    color: "#f5f4f8",
                    fontFamily: "Inter, sans-serif",
                }}
            >
                <div style={{ display: "flex", gap: 13, alignItems: "center" }}>
                    <OgMark size={48} />
                    <span style={{ fontSize: 31, fontWeight: 700, letterSpacing: -1 }}>
                        Launchstack
                    </span>
                </div>
                <div style={{ display: "flex", flexDirection: "column" }}>
                    <span style={{ fontSize: 21, color: "#c8c4d0", marginBottom: 21 }}>
                        For startup founders and small teams
                    </span>
                    <span
                        style={{
                            fontSize: 84,
                            lineHeight: 1.08,
                            fontWeight: 600,
                            letterSpacing: -4,
                        }}
                    >
                        The AI workspace that
                    </span>
                    <span
                        style={{
                            display: "flex",
                            fontSize: 84,
                            lineHeight: 1.08,
                            fontWeight: 600,
                            letterSpacing: -4,
                        }}
                    >
                        knows your startup<span style={{ color: "#a78bfa" }}>.</span>
                    </span>
                </div>
                <div
                    style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        borderTop: "1px solid #393047",
                        paddingTop: 24,
                        color: "#aca6b9",
                        fontSize: 18,
                    }}
                >
                    <span>Cited answers from your docs, notes, recordings and code.</span>
                    <span>launchstack.app</span>
                </div>
            </div>
        ),
        { ...size, fonts: await ogFonts() }
    );
}
