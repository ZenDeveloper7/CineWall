#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const APP_ID = "zen.cinewall";
const API_BASE = "https://api.themoviedb.org/3";
const IMAGE_BASE = "https://image.tmdb.org/t/p/original";
const STATE_HOME = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
const CONFIG_HOME = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
const CUSTOM_STATE_DIR = process.env.CINEWALL_STATE_DIR || "";
const STATE_DIR = CUSTOM_STATE_DIR || path.join(STATE_HOME, "omarchy-cinewall");
const STATE_FILE = path.join(STATE_DIR, "state.json");
const CURRENT_THEME_FILE = path.join(STATE_HOME, "omarchy", "current", "theme.name");
const KEYRING_ATTRIBUTES = ["service", APP_ID, "credential", "tmdb-read-token"];
const FOUR_K_WIDTH = 3840;
const MAX_ASPECT_DELTA = 0.10;
const MAX_IMAGE_BYTES = 80 * 1024 * 1024;
const MAX_CACHE_AGE_MS = 180 * 24 * 60 * 60 * 1000;

function defaultState() {
  return {
    schemaVersion: 2,
    language: "en-US",
    wallpapers: [],
    lastMovie: null,
    lastDownloadedAt: ""
  };
}

function normalizeLanguage(value) {
  const language = String(value || "").trim();
  return /^[A-Za-z]{2}(?:-[A-Za-z]{2})?$/.test(language) ? language : "en-US";
}

function normalizeWallpaper(item) {
  if (!item || typeof item !== "object") return null;
  const fileName = String(item.fileName || "");
  const filePath = String(item.path || "");
  if (!/^[A-Za-z0-9._-]+$/.test(fileName) || !path.isAbsolute(filePath)) return null;
  return {
    movieId: Math.floor(Number(item.movieId)) || 0,
    movieTitle: String(item.movieTitle || "Movie"),
    fileName,
    path: filePath,
    width: Math.floor(Number(item.width)) || 0,
    height: Math.floor(Number(item.height)) || 0,
    voteAverage: Number(item.voteAverage) || 0,
    downloadedAt: String(item.downloadedAt || "")
  };
}

function normalizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  return {
    schemaVersion: 2,
    language: normalizeLanguage(raw.language || raw.preferences?.language),
    wallpapers: (Array.isArray(raw.wallpapers) ? raw.wallpapers : []).map(normalizeWallpaper).filter(Boolean).slice(0, 500),
    lastMovie: raw.lastMovie && typeof raw.lastMovie === "object" ? {
      id: Math.floor(Number(raw.lastMovie.id)) || 0,
      title: String(raw.lastMovie.title || "Movie"),
      downloaded: Math.max(0, Math.floor(Number(raw.lastMovie.downloaded)) || 0),
      available: Math.max(0, Math.floor(Number(raw.lastMovie.available)) || 0)
    } : null,
    lastDownloadedAt: String(raw.lastDownloadedAt || "")
  };
}

function loadState() {
  let state;
  try { state = normalizeState(JSON.parse(fs.readFileSync(STATE_FILE, "utf8"))); }
  catch (_) { return defaultState(); }
  const cleaned = purgeExpiredWallpapers(state);
  if (cleaned.removed > 0) saveState(cleaned.state);
  return cleaned.state;
}

function downloadIsExpired(item, now = Date.now()) {
  const downloadedAt = Date.parse(String(item?.downloadedAt || ""));
  return !Number.isFinite(downloadedAt) || now - downloadedAt >= MAX_CACHE_AGE_MS;
}

function isOwnedWallpaper(item, configHome = CONFIG_HOME) {
  const fileName = String(item?.fileName || "");
  const filePath = path.resolve(String(item?.path || ""));
  const backgroundRoot = path.resolve(configHome, "omarchy", "backgrounds") + path.sep;
  return filePath.startsWith(backgroundRoot)
    && path.basename(filePath) === fileName
    && /^tmdb-[0-9]+-[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)$/i.test(fileName);
}

function deleteOwnedWallpaper(item, configHome = CONFIG_HOME) {
  if (!isOwnedWallpaper(item, configHome)) throw new Error("CineWall will only delete wallpapers that it created");
  try {
    const details = fs.lstatSync(item.path);
    if (!details.isFile() || details.isSymbolicLink()) throw new Error("CineWall will not delete links or non-file paths");
    fs.unlinkSync(item.path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function purgeExpiredWallpapers(state, now = Date.now()) {
  const kept = [];
  let removed = 0;
  for (const item of state.wallpapers) {
    if (!downloadIsExpired(item, now)) {
      kept.push(item);
      continue;
    }
    if (isOwnedWallpaper(item)) {
      try {
        deleteOwnedWallpaper(item);
      } catch (error) {
        if (error?.code !== "ENOENT") {
          kept.push(item);
          continue;
        }
      }
    }
    removed++;
  }
  return { state: { ...state, wallpapers: kept }, removed };
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const temporary = `${STATE_FILE}.${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(normalizeState(state), null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, STATE_FILE);
}

function keyring(args, input = undefined) {
  return spawnSync("secret-tool", args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"]
  });
}

function getToken() {
  const result = keyring(["lookup", ...KEYRING_ATTRIBUTES]);
  if (result.error?.code === "ENOENT") throw new Error("secret-tool is required but is not installed");
  return result.status === 0 ? String(result.stdout || "").trim() : "";
}

function storeToken(token) {
  const result = keyring(["store", "--label=CineWall TMDB token", ...KEYRING_ATTRIBUTES], `${token}\n`);
  if (result.error?.code === "ENOENT") throw new Error("secret-tool is required but is not installed");
  if (result.status !== 0) throw new Error(String(result.stderr || "Could not save the TMDB token").trim());
}

function clearToken() {
  const result = keyring(["clear", ...KEYRING_ATTRIBUTES]);
  if (result.error?.code === "ENOENT") throw new Error("secret-tool is required but is not installed");
}

async function readStdinLine(input = process.stdin) {
  const reader = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of reader) return String(line || "").trim();
  return "";
}

async function apiRequest(endpoint, params = {}, suppliedToken = "") {
  const token = suppliedToken || getToken();
  if (!token) throw new Error("Add a TMDB API Read Access Token first");
  const url = new URL(`${API_BASE}${endpoint}`);
  const headers = { Accept: "application/json", "User-Agent": "cinewall/0.4.0" };
  if (token.startsWith("eyJ")) headers.Authorization = `Bearer ${token}`;
  else url.searchParams.set("api_key", token);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value) !== "") url.searchParams.set(key, String(value));
  }
  let response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  } catch (error) {
    if (error?.name === "TimeoutError") throw new Error("TMDB took too long to respond");
    throw new Error("Could not reach TMDB");
  }
  let payload;
  try { payload = await response.json(); }
  catch (_) { throw new Error(`TMDB returned an unreadable response (${response.status})`); }
  if (!response.ok || payload?.success === false) {
    if (response.status === 401) throw new Error("TMDB rejected that token");
    if (response.status === 429) throw new Error("TMDB rate limit reached; try again shortly");
    throw new Error(String(payload?.status_message || `TMDB request failed (${response.status})`));
  }
  return payload;
}

function normalizeDisplays(monitors) {
  if (!Array.isArray(monitors)) return [];
  return monitors
    .filter(item => item && item.disabled !== true && item.dpmsStatus !== false)
    .map(item => {
      const transform = Math.floor(Number(item.transform)) || 0;
      let width = Math.floor(Number(item.width)) || 0;
      let height = Math.floor(Number(item.height)) || 0;
      if ([1, 3, 5, 7].includes(transform)) [width, height] = [height, width];
      return {
        name: String(item.name || "Display"),
        description: String(item.description || item.name || "Display"),
        width,
        height,
        scale: Number(item.scale) || 1,
        focused: item.focused === true
      };
    })
    .filter(item => item.width > 0 && item.height > 0);
}

function targetDisplay(displays) {
  if (!Array.isArray(displays) || displays.length === 0) return null;
  return displays.find(item => item.focused) || [...displays].sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

function detectDisplays() {
  const result = spawnSync("hyprctl", ["-j", "monitors"], { encoding: "utf8" });
  if (result.error?.code === "ENOENT") throw new Error("hyprctl is required to detect the desktop resolution");
  let monitors;
  try { monitors = JSON.parse(String(result.stdout || "")); }
  catch (_) { throw new Error("Could not read the active display resolution from Hyprland"); }
  const displays = normalizeDisplays(monitors);
  if (!displays.length) throw new Error("No active display was detected");
  return { displays, target: targetDisplay(displays) };
}

function selectBackdrops(payload, display) {
  if (!display || !display.width || !display.height) return [];
  const targetRatio = display.width / display.height;
  return (Array.isArray(payload?.backdrops) ? payload.backdrops : [])
    .map(item => ({
      filePath: String(item?.file_path || ""),
      width: Math.floor(Number(item?.width)) || 0,
      height: Math.floor(Number(item?.height)) || 0,
      aspectRatio: Number(item?.aspect_ratio) || 0,
      voteAverage: Number(item?.vote_average) || 0,
      voteCount: Math.floor(Number(item?.vote_count)) || 0
    }))
    .filter(item => /^\/[A-Za-z0-9._-]+$/.test(item.filePath))
    .filter(item => item.width >= Math.max(FOUR_K_WIDTH, display.width) && item.height >= display.height)
    .filter(item => item.width > item.height)
    .filter(item => Math.abs((item.width / item.height) / targetRatio - 1) <= MAX_ASPECT_DELTA)
    .sort((a, b) => b.voteAverage - a.voteAverage || b.voteCount - a.voteCount || b.width - a.width);
}

function currentThemeName() {
  let value = "";
  try { value = fs.readFileSync(CURRENT_THEME_FILE, "utf8").trim(); }
  catch (_) { throw new Error("Could not determine the current Omarchy theme"); }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) throw new Error("The current Omarchy theme name is unsafe");
  return value;
}

function wallpaperDirectory(themeName = currentThemeName()) {
  return path.join(CONFIG_HOME, "omarchy", "backgrounds", themeName);
}

function wallpaperFileName(movieId, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const safeExtension = [".jpg", ".jpeg", ".png", ".webp"].includes(extension) ? extension : ".jpg";
  const stem = path.basename(filePath, extension).replace(/[^A-Za-z0-9_-]/g, "");
  return `tmdb-${Math.floor(Number(movieId))}-${stem}${safeExtension}`;
}

function progressPayload(completed, total, movieTitle, fileName = "", status = "downloading") {
  const safeTotal = Math.max(0, Math.floor(Number(total)) || 0);
  const safeCompleted = Math.max(0, Math.min(safeTotal, Math.floor(Number(completed)) || 0));
  return {
    type: "progress",
    operation: "download",
    status: String(status || "downloading"),
    completed: safeCompleted,
    total: safeTotal,
    movieTitle: String(movieTitle || "Movie"),
    fileName: String(fileName || "")
  };
}

function emitProgress(completed, total, movieTitle, fileName = "", status = "downloading") {
  process.stdout.write(`${JSON.stringify(progressPayload(completed, total, movieTitle, fileName, status))}\n`);
}

async function downloadImage(url, destination) {
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(60000) }); }
  catch (error) {
    if (error?.name === "TimeoutError") throw new Error("Image download timed out");
    throw new Error("Could not download image");
  }
  if (!response.ok) throw new Error(`Image download failed (${response.status})`);
  const contentType = String(response.headers.get("content-type") || "");
  if (!contentType.startsWith("image/")) throw new Error("TMDB returned a non-image file");
  const declaredSize = Number(response.headers.get("content-length")) || 0;
  if (declaredSize > MAX_IMAGE_BYTES) throw new Error("Image is larger than the safe download limit");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw new Error("Image has an invalid file size");
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, bytes, { mode: 0o644 });
  fs.renameSync(temporary, destination);
}

function runOmarchy(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error?.code === "ENOENT") throw new Error(`${command} is required but is not installed`);
  if (result.status !== 0) throw new Error(String(result.stderr || `Could not run ${command}`).trim());
}

function publicState(state, configured, displayInfo = null) {
  const normalized = normalizeState(state);
  return {
    configured,
    language: normalized.language,
    wallpapers: normalized.wallpapers.filter(item => fs.existsSync(item.path)),
    lastMovie: normalized.lastMovie,
    lastDownloadedAt: normalized.lastDownloadedAt,
    display: displayInfo?.target || null,
    displays: displayInfo?.displays || []
  };
}

async function operationStatus() {
  return publicState(loadState(), Boolean(getToken()), detectDisplays());
}

async function operationSetToken() {
  const token = await readStdinLine();
  if (token.length < 20 || /\s/.test(token)) throw new Error("That does not look like a TMDB token");
  await apiRequest("/configuration", {}, token);
  storeToken(token);
  return publicState(loadState(), true, detectDisplays());
}

async function operationSearch(query) {
  const state = loadState();
  const text = String(query || "").trim();
  const displayInfo = detectDisplays();
  if (text.length < 2) return { ...publicState(state, Boolean(getToken()), displayInfo), results: [] };
  const payload = await apiRequest("/search/movie", {
    query: text,
    include_adult: "false",
    language: state.language,
    page: 1
  });
  const results = (Array.isArray(payload.results) ? payload.results : []).slice(0, 10).map(movie => ({
    id: Math.floor(Number(movie.id)) || 0,
    title: String(movie.title || movie.original_title || "Untitled movie"),
    originalTitle: String(movie.original_title || ""),
    posterPath: String(movie.poster_path || ""),
    releaseDate: String(movie.release_date || "")
  })).filter(movie => movie.id > 0);
  return { ...publicState(state, true, displayInfo), results };
}

async function operationLanguage(language) {
  const state = loadState();
  state.language = normalizeLanguage(language);
  saveState(state);
  return publicState(state, Boolean(getToken()), detectDisplays());
}

async function operationDownload(movieId) {
  const id = Math.floor(Number(movieId));
  if (!Number.isInteger(id) || id <= 0) throw new Error("Invalid TMDB movie id");
  const state = loadState();
  const displayInfo = detectDisplays();
  const [detail, images] = await Promise.all([
    apiRequest(`/movie/${id}`, { language: state.language }),
    apiRequest(`/movie/${id}/images`)
  ]);
  const title = String(detail.title || detail.original_title || "Movie");
  const selected = selectBackdrops(images, displayInfo.target);
  if (!selected.length) {
    throw new Error(`No 4K backdrops fit ${displayInfo.target.width}×${displayInfo.target.height} for ${title}`);
  }
  const outputDir = wallpaperDirectory();
  fs.mkdirSync(outputDir, { recursive: true, mode: 0o755 });
  const downloaded = [];
  const failures = [];
  emitProgress(0, selected.length, title, "", "starting");
  for (let index = 0; index < selected.length; index++) {
    const backdrop = selected[index];
    const fileName = wallpaperFileName(id, backdrop.filePath);
    const destination = path.join(outputDir, fileName);
    emitProgress(index, selected.length, title, fileName);
    try {
      if (!fs.existsSync(destination) || fs.statSync(destination).size === 0) {
        await downloadImage(`${IMAGE_BASE}${backdrop.filePath}`, destination);
      }
      downloaded.push({
        movieId: id,
        movieTitle: title,
        fileName,
        path: destination,
        width: backdrop.width,
        height: backdrop.height,
        voteAverage: backdrop.voteAverage,
        downloadedAt: new Date().toISOString()
      });
    } catch (error) {
      failures.push({ fileName, error: String(error.message || error) });
    }
    emitProgress(index + 1, selected.length, title, fileName);
  }
  if (!downloaded.length) throw new Error(`None of ${selected.length} matching 4K backdrops could be downloaded`);
  const byPath = new Map(state.wallpapers.map(item => [item.path, item]));
  for (const item of downloaded) byPath.set(item.path, item);
  state.wallpapers = [...byPath.values()];
  state.lastMovie = { id, title, downloaded: downloaded.length, available: selected.length };
  state.lastDownloadedAt = new Date().toISOString();
  saveState(state);
  runOmarchy("omarchy-theme-bg-set", [downloaded[0].path]);
  return { ...publicState(state, true, displayInfo), downloaded: downloaded.length, available: selected.length, failures };
}

async function operationSet(fileName) {
  const state = loadState();
  const name = String(fileName || "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("Invalid wallpaper name");
  const wallpaper = state.wallpapers.find(item => item.fileName === name);
  if (!wallpaper || !fs.existsSync(wallpaper.path)) throw new Error("That wallpaper is no longer available");
  runOmarchy("omarchy-theme-bg-set", [wallpaper.path]);
  return publicState(state, true, detectDisplays());
}

async function operationDelete(fileName) {
  const state = loadState();
  const name = String(fileName || "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("Invalid wallpaper name");
  const wallpaper = state.wallpapers.find(item => item.fileName === name);
  if (!wallpaper) throw new Error("That wallpaper is no longer available");
  const deleted = deleteOwnedWallpaper(wallpaper);
  state.wallpapers = state.wallpapers.filter(item => item.fileName !== name);
  if (state.wallpapers.length === 0) {
    state.lastMovie = null;
    state.lastDownloadedAt = "";
  }
  saveState(state);
  return { ...publicState(state, Boolean(getToken()), detectDisplays()), deleted: deleted ? 1 : 0 };
}

async function operationDeleteAll() {
  const state = loadState();
  const kept = [];
  const failures = [];
  let deleted = 0;
  for (const wallpaper of state.wallpapers) {
    try {
      if (!isOwnedWallpaper(wallpaper)) {
        kept.push(wallpaper);
        continue;
      }
      deleteOwnedWallpaper(wallpaper);
      deleted++;
    } catch (error) {
      kept.push(wallpaper);
      failures.push({ fileName: wallpaper.fileName, error: String(error.message || error) });
    }
  }
  state.wallpapers = kept;
  if (state.wallpapers.length === 0) {
    state.lastMovie = null;
    state.lastDownloadedAt = "";
  }
  saveState(state);
  return { ...publicState(state, Boolean(getToken()), detectDisplays()), deleted, failures };
}

async function operationNext() {
  runOmarchy("omarchy-theme-bg-next", []);
  return publicState(loadState(), Boolean(getToken()), detectDisplays());
}

async function run(operation, args) {
  switch (operation) {
    case "status": return operationStatus();
    case "token-set": return operationSetToken();
    case "token-clear": clearToken(); return publicState(loadState(), false, detectDisplays());
    case "search": return operationSearch(args.join(" "));
    case "language": return operationLanguage(args[0]);
    case "download": return operationDownload(args[0]);
    case "set": return operationSet(args[0]);
    case "delete": return operationDelete(args[0]);
    case "delete-all": return operationDeleteAll();
    case "next": return operationNext();
    default: throw new Error(`Unknown operation: ${operation || "(blank)"}`);
  }
}

async function main() {
  const [operation = "status", ...args] = process.argv.slice(2);
  try {
    const payload = await run(operation, args);
    process.stdout.write(`${JSON.stringify({ ok: true, operation, ...payload })}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, operation, error: String(error.message || error) })}\n`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) await main();

export {
  FOUR_K_WIDTH,
  MAX_CACHE_AGE_MS,
  MAX_ASPECT_DELTA,
  deleteOwnedWallpaper,
  downloadIsExpired,
  isOwnedWallpaper,
  normalizeDisplays,
  normalizeState,
  progressPayload,
  readStdinLine,
  selectBackdrops,
  targetDisplay,
  wallpaperFileName
};
