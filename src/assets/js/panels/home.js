/**
 * @author Luuxis
 * Licensed under CC BY-NC 4.0
 * https://creativecommons.org/licenses/by-nc/4.0/
 *
 * Edited by CentralCorp Team — Origin Studio : accueil multi-instances relié à CentralCorp
 */
"use strict";

import { logger, database, changePanel, t } from "../utils.js";
import instances, { getGamePath } from "../utils/instances.js";
import LaunchSession from "../utils/launch-session.js";
const { ipcRenderer, shell } = require("electron");
const path = require("path");
const fs = require("fs");

const FALLBACK_LOGO = "assets/images/logo.png";

// Traduction avec valeur par défaut (les clés absentes d'un fichier de langue ne s'affichent jamais brutes)
const tr = (key, fallback) => {
  const v = t(key);
  return v && v !== key ? v : fallback;
};

class Home {
  static id = "home";

  async init(config, news) {
    this.database = await new database().init();
    this.config = config;
    this.news = await news;
    this.busy = false;
    this.selectToken = 0;
    this.statusTimer = null;

    this.setStaticTexts();
    this.initBtn();
    this.initNews();
    this.initVideo();
    this.initAdvert();
    this.initPlay();

    await instances.load(config);
    this.renderLibrary();
    await this.applySelected();
  }

  /* ------------------------------------------------------------------ textes */
  setStaticTexts() {
    const $ = (id) => document.getElementById(id);
    $("play-btn").textContent = t("play");
    $("play-btn").title = t("play");
    $("server-name").textContent = t("offline");
    $("server-desc").innerHTML = `<span class="red">${t("closed")}</span>`;
    $("video-title").textContent = t("community_video");
    $("play-video-btn").innerHTML = "&#9658;";
    $("view-video-btn").textContent = t("view_video");
    $("library-title").textContent = tr("instances", "Instances");
    $("news-title").textContent = tr("news", "Actualités");
  }

  /* ------------------------------------------------------- bibliothèque */
  safeImageUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
    } catch (e) {
      return "";
    }
  }

  setIcon(el, url) {
    const safe = this.safeImageUrl(url);
    el.style.backgroundImage = `url("${safe || FALLBACK_LOGO}")`;
  }

  loaderLabel(type) {
    return !type || type === "vanilla" ? "Vanilla" : type;
  }

  renderLibrary() {
    const list = document.getElementById("instance-list");
    list.innerHTML = "";
    const selected = instances.getSelected();
    for (const inst of instances.list) {
      const item = document.createElement("div");
      item.className = "instance-item" + (selected && inst.slug === selected.slug ? " selected" : "");
      item.dataset.slug = inst.slug;
      item.title = inst.description || inst.name;

      const icon = document.createElement("div");
      icon.className = "instance-icon";
      this.setIcon(icon, inst.icon);

      const text = document.createElement("div");
      text.className = "instance-text";
      const name = document.createElement("div");
      name.className = "instance-name";
      name.textContent = inst.name;
      const sub = document.createElement("div");
      sub.className = "instance-sub";
      sub.textContent = [inst.minecraft_version, this.loaderLabel(inst.loader_type)].filter(Boolean).join(" · ");
      text.append(name, sub);

      item.append(icon, text);
      item.addEventListener("click", () => this.onSelect(inst.slug));
      list.appendChild(item);
    }
  }

  async onSelect(slug) {
    if (this.busy) return; // pas de changement d'instance pendant un lancement
    if (!instances.select(slug)) return;
    document.querySelectorAll(".instance-item").forEach((el) => {
      el.classList.toggle("selected", el.dataset.slug === slug);
    });
    this.hideError();
    await this.applySelected();
  }

  /** Met à jour la zone de lancement, le statut serveur et la page d'accueil pour l'instance sélectionnée. */
  async applySelected() {
    const inst = instances.getSelected();
    if (!inst) return;
    const token = ++this.selectToken;

    const $ = (id) => document.getElementById(id);
    $("launch-name").textContent = inst.name;
    $("launch-version").textContent = inst.minecraft_version || "—";
    $("launch-loader").textContent = this.loaderLabel(inst.loader_type);
    $("launch-desc").textContent = inst.description;
    this.setIcon($("launch-icon"), inst.icon || this.config.server_icon);
    $("hero-eyebrow").textContent = inst.server_name || (this.config.status && this.config.status.nameServer) || "Origin Studio";
    $("hero-title").textContent = inst.name;
    $("hero-text").textContent = inst.description || tr("hero_default", "Rejoignez l'aventure Origin Studio.");

    let cfg = null;
    try {
      cfg = await instances.resolve();
    } catch (e) {
      if (token === this.selectToken) this.showError(e.message);
    }
    if (token !== this.selectToken) return; // une autre instance a été choisie entre-temps

    if (cfg) {
      if (cfg.server_icon && !inst.icon) this.setIcon($("launch-icon"), cfg.server_icon);
      $("launch-loader").textContent = this.loaderLabel(cfg.loader.enable ? cfg.loader.type : "vanilla");
    }
    window.dispatchEvent(new CustomEvent("origin:instance-applied", { detail: { slug: inst.slug } }));
    this.initStatusServer(cfg ? cfg.status : this.config.status);
  }

  /* ------------------------------------------------------------ actualités */
  async initNews() {
    const container = document.querySelector(".news-list");
    container.innerHTML = "";
    if (!this.news) {
      return this.createNewsBlock(container, t("error_contacting_server"), "");
    }
    if (!this.news.length) {
      return this.createNewsBlock(container, t("no_news_available"), t("news_follow_here"));
    }
    for (const item of this.news.slice(0, 5)) {
      const date = await this.getDate(item.publish_date);
      this.createNewsBlock(container, item.title, item.content, `${date.day} ${date.month}`, item.author);
    }
  }

  htmlToText(html, max = 150) {
    const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    const text = (doc.body.textContent || "").replace(/\s+/g, " ").trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }

  createNewsBlock(container, title, content, date = "", author = "") {
    const block = document.createElement("div");
    block.className = "news-block";
    const h = document.createElement("div");
    h.className = "title";
    h.textContent = this.htmlToText(title, 90);
    block.appendChild(h);
    const meta = [date, author].filter(Boolean).join(" · ");
    if (meta) {
      const m = document.createElement("div");
      m.className = "meta";
      m.textContent = meta;
      block.appendChild(m);
    }
    const ex = this.htmlToText(content);
    if (ex) {
      const e = document.createElement("div");
      e.className = "excerpt";
      e.textContent = ex;
      block.appendChild(e);
    }
    container.appendChild(block);
  }

  async getDate(e) {
    const date = new Date(e);
    const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"].map((k) => t(k));
    if (isNaN(date.getTime())) return { year: "", month: "", day: "" };
    return { year: date.getFullYear(), month: months[date.getMonth()], day: date.getDate() };
  }

  /* ---------------------------------------------------------------- lancement */
  initPlay() {
    document.getElementById("play-btn").addEventListener("click", () => this.onPlay());
  }

  setPlayState(running) {
    const btn = document.getElementById("play-btn");
    btn.disabled = running;
    btn.textContent = running ? tr("in_progress", "En cours…") : t("play");
    document.querySelectorAll(".instance-item").forEach((el) => el.classList.toggle("locked", running));
  }

  showError(message) {
    const el = document.getElementById("launch-error");
    el.textContent = message;
    el.hidden = false;
  }

  hideError() {
    const el = document.getElementById("launch-error");
    el.hidden = true;
    el.textContent = "";
  }

  async onPlay() {
    if (this.busy || document.getElementById("play-btn").classList.contains("locked")) return;
    this.busy = true;
    this.hideError();
    this.setPlayState(true);
    this.renderProgress({ stage: "preparing", percent: null, indeterminate: true, speed: "", eta: "" });

    let launcherSettings;
    try {
      const cfg = await instances.resolve();           // configuration toute fraîche de l'instance
      launcherSettings = ((await this.database.get("1234", "launcher")) || {}).value || { launcher: { close: "close-launcher" } };
      this.openLog(cfg);
      this.log(`Instance ${cfg.slug} — Minecraft ${cfg.game_version} — loader ${cfg.loader.enable ? cfg.loader.type + " " + cfg.loader.build : "aucun"}`);
      const opts = await this.getLaunchOptions(cfg, launcherSettings);
      this.log(`Dossier de jeu : ${opts.path}`);
      this.verifyModsBeforeLaunch(cfg);
      this.startSession(opts, launcherSettings);
    } catch (e) {
      this.finishLaunch(launcherSettings, e.message || String(e));
    }
  }

  /* ---------------------------------------------------------------- journal */
  openLog(cfg) {
    this.logPath = "";
    try {
      const dir = path.join(getGamePath(cfg.dataDirectory), "launcher_config");
      fs.mkdirSync(dir, { recursive: true });
      this.logPath = path.join(dir, "launcher-debug.log");
      fs.writeFileSync(this.logPath, `[${new Date().toISOString()}] Lancement\n`);
    } catch (e) {
      this.logPath = "";
    }
  }

  log(text) {
    if (!this.logPath) return;
    try {
      fs.appendFileSync(this.logPath, `${String(text).trimEnd()}\n`);
    } catch (e) { /* journal indisponible : sans conséquence */ }
  }

  logHint() {
    return this.logPath ? ` (${tr("log_file", "Journal")} : ${this.logPath})` : "";
  }

  startSession(opts, launcherSettings) {
    const closeMode = launcherSettings.launcher && launcherSettings.launcher.close;
    this.session = new LaunchSession({
      onUpdate: (state) => this.renderProgress(state),
      onProgressRaw: (progress, size) => {
        if (Number.isFinite(progress) && Number.isFinite(size) && size > 0) {
          ipcRenderer.send("main-window-progress", { progress, size });
        }
      },
      onStarted: () => {
        this.startedAt = Date.now();
        new logger("Minecraft", "#36b030");
        ipcRenderer.send("main-window-progress-reset");
        if (closeMode === "close-launcher") ipcRenderer.send("main-window-hide");
        this.renderProgress({ stage: "starting", percent: 100, indeterminate: false, speed: "", eta: "" });
      },
      onGameData: (text) => { console.log(text); this.log(text); },
      onError: (message) => { this.lastError = message; this.log(`ERREUR : ${message}`); },
      onEnd: (reason) => {
        let error = "";
        if (reason === "error") error = `${this.lastError}${this.logHint()}`;
        else if (reason === "closed-early") error = `${tr("closed_early", "Le jeu s'est fermé avant d'avoir démarré.")}${this.logHint()}`;
        else if (this.startedAt && Date.now() - this.startedAt < 30000) error = `${tr("closed_fast", "Le jeu s'est fermé juste après son démarrage (crash probable).")}${this.logHint()}`;
        this.log(`Fin de session : ${reason}`);
        this.finishLaunch(launcherSettings, error);
      },
    });
    this.lastError = "";
    this.startedAt = 0;
    this.session.start(opts);
  }

  /** Remise à zéro complète de l'interface après un lancement terminé ou en erreur. */
  finishLaunch(launcherSettings, errorMessage) {
    const closeMode = launcherSettings && launcherSettings.launcher && launcherSettings.launcher.close;
    ipcRenderer.send("main-window-progress-reset");
    if (closeMode === "close-launcher") ipcRenderer.send("main-window-show");
    document.getElementById("progress-zone").hidden = true;
    this.busy = false;
    this.session = null;
    this.setPlayState(false);
    if (errorMessage) this.showError(errorMessage);
    new logger("Launcher", "#7289da");
  }

  stageLabel(stage) {
    const labels = {
      preparing: tr("stage_preparing", "Préparation du lancement"),
      checking: tr("stage_checking", "Vérification des fichiers"),
      downloading: tr("stage_downloading", "Téléchargement des fichiers"),
      installing: tr("stage_installing", "Installation des dépendances"),
      starting: tr("stage_starting", "Lancement du jeu"),
    };
    return labels[stage] || labels.preparing;
  }

  renderProgress(state) {
    const $ = (id) => document.getElementById(id);
    $("progress-zone").hidden = false;
    $("progress-stage").textContent = this.stageLabel(state.stage);
    const fill = $("progress-fill");
    const known = !state.indeterminate && Number.isFinite(state.percent);
    fill.classList.toggle("indeterminate", !known);
    fill.style.width = known ? `${Math.min(100, Math.max(0, state.percent)).toFixed(1)}%` : "";
    $("progress-percent").textContent = known ? `${Math.round(state.percent)} %` : "";
    $("progress-speed").textContent = state.speed || "";
    $("progress-eta").textContent = state.eta ? `${tr("remaining", "Temps restant")} : ${state.eta}` : "";
  }

  async getLaunchOptions(cfg, launcherSettings) {
    const selected = ((await this.database.get("1234", "accounts-selected")) || {}).value;
    const account = selected && selected.selected ? ((await this.database.get(selected.selected, "accounts")) || {}).value : null;
    if (!account) throw new Error(tr("no_account_selected", "Aucun compte sélectionné. Reconnectez-vous depuis les paramètres."));

    const ram = ((await this.database.get("1234", "ram")) || {}).value || { ramMin: 1, ramMax: 2 };
    const resolution = ((await this.database.get("1234", "screen")) || {}).value || { screen: { width: "<auto>" } };
    const screen = resolution.screen.width === "<auto>" ? false : { width: resolution.screen.width, height: resolution.screen.height };

    // Java : objet complet attendu par le moteur (un simple booléen laissait "type" indéfini).
    const javaSetting = ((await this.database.get("1234", "java-path")) || {}).value || {};
    const javaOption = { path: typeof javaSetting.path === "string" && javaSetting.path ? javaSetting.path : null, version: null, type: "jre" };

    const ignored = Array.isArray(cfg.ignored) ? cfg.ignored : Object.values(cfg.ignored || {});

    return {
      url: cfg.filesUrl,                                   // fichiers de CETTE instance (FileManager → storage/data/instances/<slug>)
      authenticator: account,
      timeout: 10000,
      path: getGamePath(cfg.dataDirectory),                // dossier de jeu propre à l'instance
      version: cfg.game_version,
      detached: launcherSettings.launcher.close === "close-all" ? false : true,
      downloadFileMultiple: 30,
      loader: { type: cfg.loader.type, build: cfg.loader.build, enable: cfg.loader.enable },
      verify: cfg.verify,
      ignored: [...ignored, "launcher_config"],
      intelEnabledMac: process.platform === "darwin" && process.arch === "arm64",
      JVM_ARGS: [],
      GAME_ARGS: [],
      java: javaOption,
      screen,
      memory: { min: `${ram.ramMin * 1024}M`, max: `${ram.ramMax * 1024}M` },
    };
  }

  /* ------------------------------------------------------------ statut serveur */
  async initStatusServer(status) {
    clearInterval(this.statusTimer);
    const token = this.selectToken;
    const refresh = () => this.refreshStatus(status, token);
    await refresh();
    this.statusTimer = setInterval(refresh, 60000);
  }

  async refreshStatus(status, token) {
    const nameEl = document.getElementById("server-name");
    const descEl = document.getElementById("server-desc");
    const playersEl = document.getElementById("players-connected");
    const dot = document.getElementById("status-dot");
    const setOffline = () => {
      if (token !== this.selectToken) return;
      nameEl.textContent = (status && status.nameServer) || t("server_unavailable");
      descEl.innerHTML = `<span class="red">${t("server_closed")}</span>`;
      playersEl.textContent = "0";
      dot.classList.add("off");
    };
    if (!status || !status.ip) return setOffline();

    const address = status.port ? `${status.ip}:${status.port}` : status.ip;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`https://api.mcsrvstat.us/3/${encodeURIComponent(address)}`, { signal: controller.signal });
      if (!response.ok) return setOffline();
      const data = await response.json();
      if (token !== this.selectToken) return;
      if (!data.online) return setOffline();
      nameEl.textContent = status.nameServer || address;
      descEl.innerHTML = `<span class="green">${t("server_online")}</span>`;
      const online = data.players?.online ?? 0;
      const max = data.players?.max;
      playersEl.textContent = max ? `${online}/${max}` : `${online}`;
      dot.classList.remove("off");
    } catch (e) {
      setOffline();
    } finally {
      clearTimeout(timeout);
    }
  }

  /* ----------------------------------------------------------- vidéo, annonce */
  initVideo() {
    const container = document.querySelector(".ytb-container");
    const id = this.config.video_url;
    if (!this.config.video_activate || !/^[A-Za-z0-9_-]{11}$/.test(id || "")) {
      container.style.display = "none";
      return;
    }
    const embed = `https://www.youtube.com/embed/${id}?autoplay=1${this.config.video_type === "short" ? "&playsinline=1" : ""}`;
    const thumb = container.querySelector(".youtube-thumbnail");
    thumb.querySelector(".thumbnail-img").src = `https://img.youtube.com/vi/${id}/hqdefault.jpg`;
    thumb.addEventListener("click", () => {
      thumb.innerHTML = "";
      const frame = document.createElement("iframe");
      frame.src = embed;
      frame.allow = "accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture";
      thumb.appendChild(frame);
    }, { once: true });
    container.querySelector(".ytb-btn").addEventListener("click", () => shell.openExternal(`https://youtube.com/watch?v=${id}`));
  }

  initAdvert() {
    const banner = document.querySelector(".advert-banner");
    if (!this.config.alert_activate) {
      banner.style.display = "none";
      return;
    }
    const first = String(this.config.alert_msg || "").split("</p>")[0] + "</p>";
    const scrolling = document.createElement("div");
    scrolling.classList.add("scrolling-text");
    scrolling.innerHTML = first;
    scrolling.classList.toggle("no-scroll", !this.config.alert_scroll);
    banner.innerHTML = "";
    banner.appendChild(scrolling);
    banner.style.display = "block";
  }

  initBtn() {
    document.querySelector(".settings-btn").addEventListener("click", () => changePanel("settings"));
  }

  /* ------------------------------------------------------------ mods optionnels */
  verifyModsBeforeLaunch(cfg) {
    const gameDir = getGamePath(cfg.dataDirectory);
    const modsDir = path.join(gameDir, "mods");
    const modsConfigFile = path.join(gameDir, "launcher_config", "mods_config.json");
    if (!fs.existsSync(modsDir) || !fs.existsSync(modsConfigFile)) return; // premier lancement

    let modsConfig;
    try {
      modsConfig = JSON.parse(fs.readFileSync(modsConfigFile));
    } catch (error) {
      console.error("Failed to read mods config file:", error);
      return;
    }
    for (const mod in modsConfig) {
      const files = fs.readdirSync(modsDir).filter((f) => f.startsWith(mod) && (f.endsWith(".jar") || f.endsWith(".jar-disable")));
      if (!files.length) continue;
      const current = path.join(modsDir, files[0]);
      // Même convention que l'onglet « Mods » des paramètres : .jar <-> .jar-disable
      const target = modsConfig[mod] ? current.replace(/\.jar-disable$/, ".jar") : current.replace(/\.jar$/, ".jar-disable");
      if (current !== target) fs.renameSync(current, target);
    }
  }
}

export default Home;
