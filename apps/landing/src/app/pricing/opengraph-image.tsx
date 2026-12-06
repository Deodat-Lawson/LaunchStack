import { ImageResponse } from "next/og";
import { ogFonts } from "../_components/og-fonts";

import { OgMark } from "../_components/og-mark";

// Rendered once by `next build` and written to out/ as a PNG: the site is a
// static export, so there is no runtime to draw it per request.
export const dynamic = "force-static";
export const alt = "Launchstack Pricing — Free & Open Source for Every Founder";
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
                    alignItems: "center",
                    justifyContent: "center",
                    background:
                        "linear-gradient(135deg, #080010 0%, #1a0533 40%, #2d1052 70%, #080010 100%)",
                    fontFamily: "Inter, sans-serif",
                }}
            >
                <div
                    style={{
                        position: "absolute",
                        top: "-20%",
                        left: "30%",
                        width: "40%",
                        height: "60%",
                        background:
                            "radial-gradient(ellipse, rgba(147, 51, 234, 0.3), transparent)",
                        display: "flex",
                    }}
                />
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "16px",
                        marginBottom: "24px",
                    }}
                >
                    <OgMark size={56} />
                    <span
                        style={{
                            fontSize: "40px",
                            fontWeight: 700,
                            color: "white",
                            letterSpacing: "-1px",
                        }}
                    >
                        Launchstack
                    </span>
                </div>
                <div
                    style={{
                        fontSize: "56px",
                        fontWeight: 700,
                        color: "white",
                        textAlign: "center",
                        lineHeight: 1.2,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                    }}
                >
                    <span>Free &</span>
                    <span style={{ color: "#a78bfa" }}>Open Source</span>
                </div>
                <p
                    style={{
                        fontSize: "22px",
                        color: "#a1a1aa",
                        textAlign: "center",
                        maxWidth: "600px",
                        marginTop: "20px",
                        lineHeight: 1.5,
                    }}
                >
                    No hidden costs. No usage limits. Self-host with your own API keys.
                </p>
            </div>
        ),
        { ...size, fonts: await ogFonts() }
    );
}
