import { Hono } from "hono";

/**
 * Lyrics via LRCLIB (free, no key). Moved from the web frontend
 * (/api-web/lyrics) so the EkSur app and web share one endpoint.
 * Returns plain + synced lyrics, or nulls when not found.
 */
const lyricsRoute = new Hono();

const clean = (v: string) =>
  v
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/\b(official|video|audio|lyrics?|hd|4k|full song)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();

lyricsRoute.get("/", async (c) => {
  const track = c.req.query("track")?.trim();
  const artist = c.req.query("artist")?.trim() ?? "";
  if (!track) return c.json({ lyrics: null, syncedLyrics: null });

  try {
    const url = new URL("https://lrclib.net/api/get");
    url.searchParams.set("track_name", clean(track));
    if (artist) url.searchParams.set("artist_name", clean(artist));
    const res = await fetch(url, {
      headers: { "User-Agent": "EkSur (https://blu3.navneetyadav.duckdns.org)" },
      signal: AbortSignal.timeout(6000),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        plainLyrics?: string | null;
        syncedLyrics?: string | null;
      };
      return c.json({
        lyrics: data.plainLyrics ?? null,
        syncedLyrics: data.syncedLyrics ?? null,
        source: "LRCLIB",
      });
    }
    const sUrl = new URL("https://lrclib.net/api/search");
    sUrl.searchParams.set("q", `${clean(track)} ${clean(artist)}`.trim());
    const sRes = await fetch(sUrl, {
      headers: { "User-Agent": "EkSur (https://blu3.navneetyadav.duckdns.org)" },
      signal: AbortSignal.timeout(6000),
    });
    if (sRes.ok) {
      const list = (await sRes.json()) as Array<{
        plainLyrics?: string | null;
        syncedLyrics?: string | null;
      }>;
      const first = Array.isArray(list) ? list[0] : null;
      if (first) {
        return c.json({
          lyrics: first.plainLyrics ?? null,
          syncedLyrics: first.syncedLyrics ?? null,
          source: "LRCLIB",
        });
      }
    }
  } catch {
    // fall through to nulls
  }
  return c.json({ lyrics: null, syncedLyrics: null });
});

export default lyricsRoute;
