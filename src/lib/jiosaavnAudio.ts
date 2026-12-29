import CryptoJS from "crypto-js";
import { normalizeStr, decodeEntities, isDurationMatchMs, upscaleJioImage } from "./matching.js";

const JIOSAAVN_DES_KEY = "38346591";
const SEARCH_BASE = "https://www.jiosaavn.com/api.php";
const SONG_BASE = "https://www.jiosaavn.com/api.php";

interface JioSong {
  id: string;
  title: string;
  album: string;
  artists: string;
  image: string;
  duration: number;
  has320: boolean;
  encryptedUrl: string;
}

interface ResolveResult {
  url: string;
  source: "jiosaavn";
  videoId: string;
}

export interface JioSearchTrack {
  id: string;
  videoId: string;
  name: string;
  duration_ms: number;
  artists: { name: string }[];
  album: { name: string };
  image: string;
  source: string;
}

function decryptMediaUrl(encrypted: string): string {
  const key = CryptoJS.enc.Utf8.parse(JIOSAAVN_DES_KEY);
  const ciphertext = CryptoJS.enc.Base64.parse(encrypted);
  const decrypted = CryptoJS.DES.decrypt(
    { ciphertext } as any,
    key,
    { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.NoPadding },
  );
  const result = CryptoJS.enc.Utf8.stringify(decrypted);
  return result.replace(/[^\x20-\x7E]/g, "").trim();
}

function getBestQualityUrl(encryptedUrl: string, has320: boolean): string {
  const baseUrl = decryptMediaUrl(encryptedUrl);
  if (!baseUrl) return "";
  if (has320) {
    return baseUrl.replace(/_(96|128)(?=[._])/, "_320");
  }
  return baseUrl;
}

async function searchJioSaavn(query: string): Promise<JioSong[]> {
  const url = new URL(SEARCH_BASE);
  url.searchParams.set("__call", "search.getResults");
  url.searchParams.set("_format", "json");
  url.searchParams.set("_marker", "0");
  url.searchParams.set("ctx", "wap6dot0");
  url.searchParams.set("q", query);
  url.searchParams.set("n", "5");
  url.searchParams.set("p", "1");

  const res = await fetch(url.toString(), {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Referer: "https://www.jiosaavn.com/",
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) return [];
  const data = await res.json();
  const results: any[] = data?.results ?? [];
  return results.map((raw) => ({
    id: raw.id,
    title: decodeEntities(raw.song || raw.title || ""),
    album: decodeEntities(raw.album || ""),
    artists: decodeEntities(raw.primary_artists || raw.singers || raw.music || ""),
    image: upscaleJioImage(raw.image || ""),
    duration: Number(raw.duration) || 0,
    has320: raw["320kbps"] === "true" || raw["320kbps"] === true,
    encryptedUrl: raw.encrypted_media_url || "",
  }));
}

async function getSongDetails(id: string): Promise<JioSong | null> {
  const url = new URL(SONG_BASE);
  url.searchParams.set("__call", "song.getDetails");
  url.searchParams.set("cc", "in");
  url.searchParams.set("_marker", "0");
  url.searchParams.set("_format", "json");
  url.searchParams.set("pids", id);

  const res = await fetch(url.toString(), {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      Referer: "https://www.jiosaavn.com/",
    },
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) return null;
  const data = await res.json();
  const raw = data?.[id];
  if (!raw) return null;

  return {
    id: raw.id,
    title: raw.song || raw.title || "",
    album: raw.album || "",
    artists: raw.primary_artists || raw.singers || raw.music || "",
    image: upscaleJioImage(raw.image || ""),
    duration: Number(raw.duration) || 0,
    has320: raw["320kbps"] === "true" || raw["320kbps"] === true,
    encryptedUrl: raw.encrypted_media_url || "",
  };
}

function normalizeQuery(name: string, artists?: string): string {
  let q = name.trim();
  if (artists?.trim()) q += ` ${artists.trim().split(",")[0].trim()}`;
  return q.toLowerCase().replace(/\(.*?\)/g, "").replace(/\[.*?\]/g, "").trim();
}

/** Core title: drop (From "Movie"), [..], feat./ft., - Remix/Version tails. */
export function coreTitle(title: string): string {
  return normalizeStr(
    decodeEntities(title)
      .replace(/\(from[^)]*\)/gi, "")
      .replace(/\[[^\]]*\]/g, "")
      .replace(/\b(feat|ft)\b.*$/i, ""),
  ).replace(/\s+(remix|version|reprise|unplugged|lofi|slowed|sped up)$/, "").trim();
}

function isJioMatch(title: string, expectedTitle: string): boolean {
  const a = coreTitle(title);
  const b = coreTitle(expectedTitle);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

const VARIANT_RE = /remix|eclipsa|version|reprise|unplugged|lofi|slowed|sped|karaoke|instrumental/i;
function scoreCandidate(
  song: JioSong, name: string, artists: string | undefined, expectedDuration: number | undefined,
): number {
  if (!song.encryptedUrl || !isJioMatch(song.title, name)) return -1;
  let score = coreTitle(song.title) === coreTitle(name) ? 50 : 30;
  const expectedArtists = normalizeStr(artists ?? "").split(" ").filter((w) => w.length > 2);
  const songArtists = normalizeStr(song.artists);
  const artistHit = expectedArtists.some((w) => songArtists.includes(w));
  if (artistHit) score += 25;
  else if (expectedArtists.length) score -= 10;
  if (expectedDuration && song.duration) {
    const diffSec = Math.abs(song.duration - expectedDuration / 1000);
    if (diffSec <= 3) score += 20;
    else if (diffSec <= 10 && artistHit) score += 8; // YT/Jio durations often differ by seconds
    else return -1;
  }
  // Penalize variants unless the expected title asks for one.
  if (VARIANT_RE.test(song.title) && !VARIANT_RE.test(name)) score -= 30;
  if (song.has320) score += 2;
  return score;
}

export async function searchJioSaavnResults(query: string): Promise<JioSearchTrack[]> {
  try {
    const url = new URL(SEARCH_BASE);
    url.searchParams.set("__call", "search.getResults");
    url.searchParams.set("_format", "json");
    url.searchParams.set("_marker", "0");
    url.searchParams.set("ctx", "wap6dot0");
    url.searchParams.set("q", normalizeQuery(query));
    url.searchParams.set("n", "20");
    url.searchParams.set("p", "1");

    const res = await fetch(url.toString(), {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Referer: "https://www.jiosaavn.com/",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) return [];
    const data = await res.json();
    const results: any[] = data?.results ?? [];

    return results.map((raw: any) => ({
      id: raw.id || "",
      videoId: raw.id || "",
      name: raw.song || raw.title || "",
      duration_ms: (Number(raw.duration) || 0) * 1000,
      artists: [{ name: raw.primary_artists || raw.singers || raw.music || "Unknown" }],
      album: { name: raw.album || "" },
image: upscaleJioImage(raw.image || ""),
      source: "jiosaavn",
    }));
  } catch (err) {
    console.error("[JioSaavn] search failed:", err);
    return [];
  }
}

export async function resolveJioSaavnById(id: string, expectedName?: string): Promise<ResolveResult | null> {
  try {
    const details = await getSongDetails(id);
    if (!details?.encryptedUrl) return null;
    if (expectedName && !isJioMatch(details.title, expectedName)) return null;
    const url = getBestQualityUrl(details.encryptedUrl, details.has320);
    if (url) return { url, source: "jiosaavn", videoId: id };
    return null;
  } catch (err) {
    console.error("[JioSaavn] resolveById failed:", err);
    return null;
  }
}

function isDurationMatch(actualSec: number, expectedMs: number | undefined): boolean {
  if (!expectedMs) return true;
  if (!actualSec) return true;
  return isDurationMatchMs(actualSec * 1000, expectedMs);
}

export async function resolveJioSaavn(
  videoId: string,
  name: string,
  artists?: string,
  expectedDuration?: number,
): Promise<ResolveResult | null> {
  try {
    const core = coreTitle(name);
    const movie = decodeEntities(name).match(/\(from\s+"?([^")]+)"?\)/i)?.[1]?.trim();
    const firstArtist = artists?.trim().split(",")[0].trim();
    const queries = [...new Set([
      normalizeQuery(name, artists),
      firstArtist ? `${core} ${firstArtist.toLowerCase()}` : core,
      movie ? `${core} ${movie.toLowerCase()}` : "",
      core,
    ].filter(Boolean))];

    for (const query of queries) {
      const candidates = await searchJioSaavn(query);
      const ranked = candidates
        .map((song) => ({ song, score: scoreCandidate(song, name, artists, expectedDuration) }))
        .filter((c) => c.score > 0)
        .sort((a, b) => b.score - a.score);
      for (const { song } of ranked.slice(0, 3)) {
        const details = song.id ? await getSongDetails(song.id) : null;
        const pick = details?.encryptedUrl ? details : song;
        if (scoreCandidate(pick, name, artists, expectedDuration) <= 0) continue;
        const url = getBestQualityUrl(pick.encryptedUrl, pick.has320);
        if (url) return { url, source: "jiosaavn", videoId };
      }
    }
    return null;
  } catch (err) {
    console.error("[JioSaavn] resolve failed:", err);
    return null;
  }
}
