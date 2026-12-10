import { describe, it, expect } from "vitest";

// A static import of worker.js fails `tsc --noEmit` with TS7016, since the file has no types.
const worker = (import.meta as any).glob("../../../../deploy/deep-link-redirect/worker.js", {
  eager: true,
})["../../../../deploy/deep-link-redirect/worker.js"].default;

const NETWORK = "uhC0kA2HVDi-ANZP1D1H6cNSZTmdKwVEXba0Aa6DtW2f0Ntkn_BNw";
const ACTIONS = ["pay", "request", "trade", "view", "agreement-pay", "agreement-request"];
const ENV = { SCHEME: "example-release", DOWNLOAD_URL: "https://example.org/releases" };
const ATTACK = `"><script>alert(1)</script>'</script>`;

const open = (url: string, env: Record<string, string> = ENV): Promise<Response> =>
  worker.fetch(new Request(url), env);

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  );
  return `'sha256-${btoa(String.fromCharCode(...digest))}'`;
}

async function readPage(response: Response) {
  expect(response.status).toBe(200);
  const html = await response.text();
  const page = new DOMParser().parseFromString(html, "text/html");
  const [script, ...moreScripts] = Array.from(page.querySelectorAll("script"));
  const [style, ...moreStyles] = Array.from(page.querySelectorAll("style"));
  expect(moreScripts).toEqual([]);
  expect(moreStyles).toEqual([]);
  const scriptText = script?.textContent ?? "";
  const styleText = style?.textContent ?? "";
  expect(Object.fromEntries(response.headers)).toMatchObject({
    "content-security-policy": `default-src 'none'; script-src ${await sha256(scriptText)}; style-src ${await sha256(styleText)}; frame-ancestors 'none'`,
    "cache-control": "no-store",
    "strict-transport-security": "max-age=31536000",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  });
  const opened = { href: "" };
  new Function("document", "location", scriptText)(page, opened);
  for (const element of Array.from(page.querySelectorAll("*"))) {
    for (const name of element.getAttributeNames()) {
      expect(name === "style" || name === "hidden" || name.startsWith("on")).toBe(false);
    }
  }
  const button = (label: string) =>
    Array.from(page.querySelectorAll("a")).find(a => a.textContent?.trim() === label);
  return {
    html,
    scriptText,
    styleText,
    openHref: button("Open Unyt")?.getAttribute("href"),
    downloadHref: button("Download Unyt")?.getAttribute("href"),
    scriptOpens: opened.href,
  };
}

describe("the link Worker", () => {
  it.each(ACTIONS)(
    "sends /<network>/%s to the app's scheme, path and query unchanged",
    async action => {
      const query = "?to=uhCAktHkOcfbVNJAPGlL5ATeoyYIUsfoGt9B4z9jN6Z2pYvesBxlC&amount=10%20HF";
      const page = await readPage(
        await open(`https://link.example.org/${NETWORK}/${action}${query}`)
      );
      const link = `example-release://${NETWORK}/${action}${query}`;
      expect(page.openHref).toBe(link);
      expect(page.scriptOpens).toBe(link);
      expect(page.downloadHref).toBe(ENV.DOWNLOAD_URL);
    }
  );

  it.each([
    "/",
    `/${NETWORK}`,
    `/${NETWORK}/pay/`,
    `/${NETWORK}/pay/more`,
    `//${NETWORK}/pay`,
    `/${NETWORK}/Pay`,
    `/${NETWORK}/swap`,
    `/${NETWORK}/open`,
    `/open/${NETWORK}`,
    `/transfer/${NETWORK}`,
    `/${NETWORK.slice(0, -1)}/pay`,
    `/${NETWORK}A/pay`,
    `/${NETWORK.slice(0, -1)}+/pay`,
    `/${NETWORK.replace("uhC0k", "uhc0k")}/pay`,
    `/${NETWORK.replace("uhC0k", "uhCAk")}/pay`,
    "/favicon.ico",
  ])("answers %s with a 404", async path => {
    const response = await open(`https://link.example.org${path}?amount=10%20HF`);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain("example-release");
  });

  it("redirects http to https before anything else, path and query unchanged", async () => {
    const response = await open(`http://link.example.org/${NETWORK}/pay?amount=1`, {});
    expect(response.status).toBe(301);
    expect(Object.fromEntries(response.headers)).toEqual({
      location: `https://link.example.org/${NETWORK}/pay?amount=1`,
    });
  });

  it.each<Record<string, string>>([
    {},
    { SCHEME: "example-release" },
    { DOWNLOAD_URL: "https://example.org/releases" },
  ])("opens nothing when the deploy leaves out SCHEME or DOWNLOAD_URL: %j", async env => {
    const response = await open(`https://link.example.org/${NETWORK}/pay`, env);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain(NETWORK);
  });

  it("writes the link and the download address only escaped", async () => {
    const url = `https://link.example.org/${NETWORK}/pay?memo=${ATTACK}&amp;=&to=x`;
    const downloadUrl = `https://example.org/releases?${ATTACK}&amp;`;
    const page = await readPage(await open(url, { ...ENV, DOWNLOAD_URL: downloadUrl }));
    expect(page.openHref).toBe(`example-release://${NETWORK}/pay${new URL(url).search}`);
    expect(page.downloadHref).toBe(downloadUrl);
    expect(page.html.match(/<\/script/g)).toHaveLength(1);
    for (const [, raw] of page.html.matchAll(/href="([^"]*)"/g)) {
      expect(raw).not.toMatch(/[<>'"]|&(?![a-z]+;|#\d+;)/);
    }
  });

  it("serves the same script for every link, with no copy of the link in it", async () => {
    const pay = await readPage(await open(`https://link.example.org/${NETWORK}/pay?memo=one`));
    const view = await readPage(await open(`https://link.example.org/${NETWORK}/view?memo=two`));
    expect(view.scriptText).toBe(pay.scriptText);
    expect(view.styleText).toBe(pay.styleText);
    for (const part of [NETWORK, ENV.SCHEME, "memo"]) expect(pay.scriptText).not.toContain(part);
  });

  it("shows the Open Unyt button from the start, next to the download button", async () => {
    const page = await readPage(await open(`https://link.example.org/${NETWORK}/pay`));
    expect(page.openHref).toBeTruthy();
    expect(page.downloadHref).toBeTruthy();
    expect(page.styleText).not.toMatch(/display:\s*none|visibility:\s*hidden/);
  });
});
