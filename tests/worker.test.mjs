import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import {
  FOUR_K_WIDTH,
  MAX_CACHE_AGE_MS,
  downloadIsExpired,
  normalizeDisplays,
  normalizeState,
  progressPayload,
  readStdinLine,
  selectBackdrops,
  targetDisplay,
  wallpaperFileName
} from "../scripts/cinewall.mjs";

test("credential input survives stdin closing after the first line", async () => {
  const token = "0123456789abcdef0123456789abcdef";
  assert.equal(await readStdinLine(Readable.from([`${token}\n`])), token);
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
