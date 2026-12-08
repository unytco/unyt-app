import { describe, it, expect } from "vitest";

const worker = (import.meta as any).glob("../../../../deploy/deep-link-redirect/worker.ts", {
  eager: true,
})["../../../../deploy/deep-link-redirect/worker.ts"].default;

const redirect = (env: Record<string, string>): Promise<Response> =>
  worker.fetch(new Request("https://unyt.co/open/abc?x=1"), env);

describe("the deep-link redirect Worker", () => {
  it.each<Record<string, string>>([
    {},
    { SCHEME: "example-release" },
    { DOWNLOAD_URL: "https://example.org/releases" },
  ])("redirects nowhere when the deploy leaves out SCHEME or DOWNLOAD_URL: %j", async env => {
    const response = await redirect(env);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("://open/");
  });

  it("opens the scheme and offers the download the deploy names", async () => {
    const body = await (
      await redirect({ SCHEME: "example-release", DOWNLOAD_URL: "https://example.org/releases" })
    ).text();
    expect(body).toContain('"example-release://open/abc?x=1"');
    expect(body).toContain('"https://example.org/releases"');
  });
});
