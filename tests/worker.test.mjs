import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  FOUR_K_WIDTH,
  MAX_BACKDROPS,
  MAX_CACHE_AGE_MS,
  MAX_JSON_RESPONSE_BYTES,
  MAX_STDIN_BYTES,
  apiRequest,
  chooseTmdbMovie,
  deleteOwnedWallpaper,
  downloadIsExpired,
  fetchWithoutRedirects,
  frameThrowerRequest,
  isSafeRasterImageType,
  isOwnedWallpaper,
  isRegularOwnedWallpaper,
  normalizeDisplays,
  normalizeFrameThrowerResults,
  normalizeState,
  progressPayload,
  publicFrameThrowerResult,
  publicTmdbResult,
  rasterSignatureType,
  readResponseBytes,
  readJsonResponse,
  readStdinLine,
  requireKeyringSuccess,
  safeFrameThrowerPreviewUrl,
  safeTmdbPosterUrl,
  selectBackdrops,
  targetDisplay,
  wallpaperFileName
} from "../scripts/cinewall.mjs";

test("every QML Text item explicitly renders plain text", () => {
  const source = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8");
  const textItems = source.match(/^\s*Text \{/gm) || [];
  assert.ok(textItems.length > 0);
  assert.doesNotMatch(source, /Text \{\n(?!\s*textFormat: Text\.PlainText)/);
});

test("QML only displays locally cached provider previews", () => {
  const source = fs.readFileSync(new URL("../BarWidget.qml", import.meta.url), "utf8");
  const resultImage = source.slice(source.indexOf("function resultImage"), source.indexOf("function runSearch"));
  assert.doesNotMatch(resultImage, /previewUrl/);
  assert.doesNotMatch(resultImage, /posterUrl|posterPath|https?:/);
  assert.match(resultImage, /Util\.fileUrl\(localPreview\)/);
});

test("FrameThrower frames collapse to distinct film discovery results", () => {
  const results = normalizeFrameThrowerResults({ data: [
    {
      id: "frame-low",
      thumbnail: "https://example.test/low.webp",
      score: 0.5,
      prompt: "Orange haze",
      film: { title: "Blade Runner 2049", year: 2017, slug: "blade-runner-2049-2017", director: "Denis Villeneuve" }
    },
    {
      id: "frame-high",
      thumbnail: "https://example.test/high.webp",
      score: 0.9,
      film: { title: "Blade Runner 2049", year: 2017, slug: "blade-runner-2049-2017", director: "Denis Villeneuve" }
    },
    {
      id: "frame-other",
      thumbUrl: "https://example.test/other.webp",
      film: { title: "Dune", year: 2021, slug: "dune-2021", tmdbId: 438631 }
    }
  ] });
  assert.equal(results.length, 2);
  assert.equal(results[0].provider, "framethrower");
  assert.equal(results[0].previewUrl, "https://example.test/high.webp");
  assert.equal(results[1].tmdbId, 438631);
});

test("FrameThrower film identity resolves to the best TMDB title and year", () => {
  const match = chooseTmdbMovie({ results: [
    { id: 1, title: "Dune", release_date: "1984-12-14", popularity: 100 },
    { id: 2, title: "Dune", release_date: "2021-09-15", popularity: 50 },
    { id: 3, title: "Dune: Part Two", release_date: "2024-02-27", popularity: 500 }
  ] }, "Dune", 2021);
  assert.equal(match.id, 2);
});

test("FrameThrower preview downloads are restricted to approved HTTPS hosts", () => {
  assert.equal(safeFrameThrowerPreviewUrl("https://frames.shotspot.pro/thumb/a.jpg.webp").hostname, "frames.shotspot.pro");
  assert.equal(safeFrameThrowerPreviewUrl("https://cdn.framethrower.ai/a.webp").hostname, "cdn.framethrower.ai");
  assert.equal(safeFrameThrowerPreviewUrl("http://frames.shotspot.pro/a.webp"), null);
  assert.equal(safeFrameThrowerPreviewUrl("https://example.com/a.webp"), null);
  assert.equal(safeFrameThrowerPreviewUrl("https://user@frames.shotspot.pro/a.webp"), null);
  assert.equal(safeFrameThrowerPreviewUrl("https://frames.shotspot.pro:8443/a.webp"), null);
});

test("TMDB poster downloads are restricted to the fixed HTTPS image host", () => {
  assert.equal(safeTmdbPosterUrl("/safe.jpg").href, "https://image.tmdb.org/t/p/w154/safe.jpg");
  assert.equal(safeTmdbPosterUrl("https://example.com/a.jpg"), null);
  assert.equal(safeTmdbPosterUrl("/../../private.jpg"), null);
  assert.equal(safeTmdbPosterUrl("//example.com/a.jpg"), null);
});

test("provider URLs are removed before results reach QML", () => {
  assert.deepEqual(publicFrameThrowerResult({
    title: "Arrival",
    previewPath: "/tmp/preview.jpg",
    previewUrl: "https://frames.shotspot.pro/a.webp",
    deepLink: "https://framethrower.ai/frame/a"
  }), { title: "Arrival", previewPath: "/tmp/preview.jpg" });
  assert.deepEqual(publicTmdbResult({
    title: "Arrival",
    previewPath: "/tmp/poster.jpg",
    posterPath: "/remote.jpg"
  }), { title: "Arrival", previewPath: "/tmp/poster.jpg" });
});

test("all HTTP requests reject redirects", async () => {
  const originalFetch = globalThis.fetch;
  let requestOptions;
  globalThis.fetch = async (_url, options) => {
    requestOptions = options;
    return new Response("ok", { status: 200 });
  };
  try {
    await fetchWithoutRedirects("https://example.test/image", { headers: { Accept: "image/webp" } });
    assert.equal(requestOptions.redirect, "error");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("image response streaming enforces limits before buffering completes", async () => {
  assert.deepEqual(await readResponseBytes(new Response(new Uint8Array([1, 2, 3])), 3, "too large"), Buffer.from([1, 2, 3]));
  await assert.rejects(readResponseBytes(new Response(new Uint8Array([1, 2, 3, 4])), 3, "too large"), /too large/);
  await assert.rejects(readResponseBytes(new Response(null), 3, "too large"), /did not contain a body/);
});

test("provider JSON rejects an oversized declared Content-Length before parsing", async () => {
  const response = new Response('{"ok":true}', {
    status: 200,
    headers: { "Content-Length": String(MAX_JSON_RESPONSE_BYTES + 1) }
  });
  await assert.rejects(readJsonResponse(response, "Provider"), /response is too large/);
});

test("provider JSON is bounded while streaming without trusting Content-Length", async () => {
  for (const declaredLength of [undefined, "1"]) {
    const headers = {};
    if (declaredLength !== undefined) headers["Content-Length"] = declaredLength;
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('{"data":"'));
        controller.enqueue(Buffer.alloc(MAX_JSON_RESPONSE_BYTES, 120));
        controller.enqueue(Buffer.from('"}'));
        controller.close();
      }
    }), { status: 200, headers });
    await assert.rejects(readJsonResponse(response, "Provider"), /response is too large/);
  }
});

test("TMDB and FrameThrower clients use bounded JSON parsing", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from('{"data":"'));
      controller.enqueue(Buffer.alloc(MAX_JSON_RESPONSE_BYTES, 120));
      controller.close();
    }
  }), { status: 200 });
  try {
    await assert.rejects(apiRequest("/configuration", {}, "token-value-long-enough"), /TMDB response is too large/);
    await assert.rejects(frameThrowerRequest("/suggest", {}, "ft_test_token_value"), /FrameThrower response is too large/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("provider JSON must be a non-empty object", async () => {
  for (const body of ["null", "[]", "not-json", ""]) {
    await assert.rejects(readJsonResponse(new Response(body, { status: 200 }), "Provider"), /unreadable response/);
  }
  assert.deepEqual(await readJsonResponse(new Response('{"ok":true}', { status: 200 }), "Provider"), { ok: true });
});

test("only supported raster image media types are accepted", () => {
  assert.equal(isSafeRasterImageType("image/jpeg; charset=binary"), true);
  assert.equal(isSafeRasterImageType("image/webp"), true);
  assert.equal(isSafeRasterImageType("image/svg+xml"), false);
  assert.equal(isSafeRasterImageType("text/html"), false);
  assert.equal(rasterSignatureType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), "image/jpeg");
  assert.equal(rasterSignatureType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), "image/png");
  assert.equal(rasterSignatureType(Buffer.from("<svg></svg>")), "");
});

test("failed keyring mutations are never treated as successful", () => {
  assert.doesNotThrow(() => requireKeyringSuccess({ status: 0 }, "fallback"));
  assert.throws(() => requireKeyringSuccess({ status: 1, stderr: "keyring locked" }, "fallback"), /keyring locked/);
  assert.throws(() => requireKeyringSuccess({ status: null, error: { code: "ENOENT" } }, "fallback"), /secret-tool is required/);
});

test("credential input survives stdin closing after the first line", async () => {
  const token = "0123456789abcdef0123456789abcdef";
  assert.equal(await readStdinLine(Readable.from([`${token}\n`])), token);
  await assert.rejects(readStdinLine(Readable.from([Buffer.alloc(MAX_STDIN_BYTES + 1)])), /input is too large/);
});

test("download progress payload is bounded and machine-readable", () => {
  assert.deepEqual(progressPayload(3, 5, "Dune", "wallpaper.jpg"), {
    type: "progress",
    operation: "download",
    status: "downloading",
    completed: 3,
    total: 5,
    movieTitle: "Dune",
    fileName: "wallpaper.jpg"
  });
  assert.equal(progressPayload(99, 5, "Dune").completed, 5);
});

test("TMDB downloads expire within six months", () => {
  const now = Date.parse("2026-08-20T00:00:00.000Z");
  assert.equal(downloadIsExpired({ downloadedAt: new Date(now - MAX_CACHE_AGE_MS + 1000).toISOString() }, now), false);
  assert.equal(downloadIsExpired({ downloadedAt: new Date(now - MAX_CACHE_AGE_MS).toISOString() }, now), true);
  assert.equal(downloadIsExpired({ downloadedAt: "" }, now), true);
});

test("wallpaper deletion is limited to CineWall-owned regular files", t => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "cinewall-delete-"));
  t.after(() => fs.rmSync(configHome, { recursive: true, force: true }));
  const backgroundDir = path.join(configHome, "omarchy", "backgrounds", "test-theme");
  fs.mkdirSync(backgroundDir, { recursive: true });

  const fileName = "tmdb-550-safe.jpg";
  const filePath = path.join(backgroundDir, fileName);
  fs.writeFileSync(filePath, "image");
  const owned = { fileName, path: filePath };
  assert.equal(isOwnedWallpaper(owned, configHome), true);
  assert.equal(isRegularOwnedWallpaper(owned, configHome), true);
  assert.equal(deleteOwnedWallpaper(owned, configHome), true);
  assert.equal(fs.existsSync(filePath), false);
  assert.equal(deleteOwnedWallpaper(owned, configHome), false);

  const outside = { fileName, path: path.join(configHome, fileName) };
  assert.equal(isOwnedWallpaper(outside, configHome), false);
  assert.equal(isRegularOwnedWallpaper(outside, configHome), false);
  assert.throws(() => deleteOwnedWallpaper(outside, configHome), /only delete wallpapers that it created/);

  const target = path.join(backgroundDir, "target.jpg");
  const linkName = "tmdb-550-link.jpg";
  const linkPath = path.join(backgroundDir, linkName);
  fs.writeFileSync(target, "image");
  fs.symlinkSync(target, linkPath);
  assert.equal(isOwnedWallpaper({ fileName: linkName, path: linkPath }, configHome), true);
  assert.equal(isRegularOwnedWallpaper({ fileName: linkName, path: linkPath }, configHome), false);
  assert.throws(() => deleteOwnedWallpaper({ fileName: linkName, path: linkPath }, configHome), /will not delete links/);
});

test("display detection ignores inactive outputs and handles rotation", () => {
  const displays = normalizeDisplays([
    { name: "off", width: 3840, height: 2160, disabled: true },
    { name: "portrait", description: "Portrait", width: 2560, height: 1440, transform: 1, dpmsStatus: true },
    { name: "main", description: "Main", width: 1920, height: 1080, transform: 0, focused: true, dpmsStatus: true }
  ]);
  assert.deepEqual(displays.map(item => [item.name, item.width, item.height]), [
    ["portrait", 1440, 2560],
    ["main", 1920, 1080]
  ]);
  assert.equal(targetDisplay(displays).name, "main");
});

test("largest active display is used when none is focused", () => {
  const displays = normalizeDisplays([
    { name: "small", width: 1920, height: 1080 },
    { name: "large", width: 3840, height: 2160 }
  ]);
  assert.equal(targetDisplay(displays).name, "large");
});

test("4K backdrop selection respects display size and aspect ratio", () => {
  const display = { width: 1920, height: 1080 };
  const selected = selectBackdrops({ backdrops: [
    { file_path: "/best.jpg", width: 3840, height: 2160, vote_average: 8, vote_count: 3 },
    { file_path: "/lower.jpg", width: 7680, height: 4320, vote_average: 6, vote_count: 20 },
    { file_path: "/too-small.jpg", width: 2560, height: 1440, vote_average: 10 },
    { file_path: "/cinemascope.jpg", width: 4096, height: 1716, vote_average: 9 },
    { file_path: "unsafe/../../x.jpg", width: 3840, height: 2160, vote_average: 10 }
  ] }, display);
  assert.equal(FOUR_K_WIDTH, 3840);
  assert.deepEqual(selected.map(item => item.filePath), ["/best.jpg", "/lower.jpg"]);
});

test("a provider cannot trigger an unbounded number of image downloads", () => {
  const backdrops = Array.from({ length: MAX_BACKDROPS + 20 }, (_, index) => ({
    file_path: `/safe-${index}.jpg`,
    width: 3840,
    height: 2160,
    vote_average: index
  }));
  assert.equal(selectBackdrops({ backdrops }, { width: 1920, height: 1080 }).length, MAX_BACKDROPS);
});

test("ultrawide displays accept matching 4K-wide backdrops", () => {
  const selected = selectBackdrops({ backdrops: [
    { file_path: "/wide.jpg", width: 5120, height: 2160, vote_average: 7 },
    { file_path: "/sixteen-nine.jpg", width: 3840, height: 2160, vote_average: 9 }
  ] }, { width: 3440, height: 1440 });
  assert.deepEqual(selected.map(item => item.filePath), ["/wide.jpg"]);
});

test("wallpaper names are deterministic and path-safe", () => {
  assert.equal(wallpaperFileName(550, "/abc_123.jpg"), "tmdb-550-abc_123.jpg");
  assert.equal(wallpaperFileName(550, "/odd name.gif"), "tmdb-550-oddname.jpg");
});

test("legacy state migrates without preserving countdown data", () => {
  const state = normalizeState({
    schemaVersion: 1,
    preferences: { language: "hi-IN" },
    movies: [{ id: 1 }],
    events: [{ id: "old" }],
    wallpapers: [{
      movieId: 550,
      movieTitle: "Fight Club",
      fileName: "tmdb-550-a.jpg",
      path: "/tmp/tmdb-550-a.jpg",
      width: 3840,
      height: 2160
    }]
  });
  assert.equal(state.schemaVersion, 2);
  assert.equal(state.language, "hi-IN");
  assert.equal(state.wallpapers.length, 1);
  assert.equal("movies" in state, false);
  assert.equal("events" in state, false);
});
