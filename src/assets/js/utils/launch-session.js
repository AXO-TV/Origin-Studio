/**
 * Origin Studio — session de lancement
 *
 * Enveloppe le moteur minecraft-java-core-azbetter et traduit ses VRAIS evenements
 * (check / progress / extract / patch / speed / estimated / data / close / error)
 * en un etat d'interface unique. Rien n'est simule : sans evenement, la barre reste indeterminee.
 */
import { installRobustDownloader } from './downloader-patch.js';
const { Launch } = require('minecraft-java-core-azbetter');

const MB = 1048576;

export function formatSpeed(bytesPerSecond) {
    const v = Number(bytesPerSecond);
    if (!Number.isFinite(v) || v <= 0) return '';
    return v >= MB ? `${(v / MB).toFixed(1)} Mo/s` : `${Math.round(v / 1024)} Ko/s`;
}

export function formatEta(seconds) {
    const s = Number(seconds);
    if (!Number.isFinite(s) || s <= 0 || s > 86400) return '';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = Math.floor(s % 60);
    if (h > 0) return `${h} h ${String(m).padStart(2, '0')} min`;
    if (m > 0) return `${m} min ${String(r).padStart(2, '0')} s`;
    return `${r} s`;
}

export function toPercent(done, total) {
    const d = Number(done), t = Number(total);
    if (!Number.isFinite(d) || !Number.isFinite(t) || t <= 0) return null;
    return Math.min(100, Math.max(0, (d / t) * 100));
}

function errorMessage(err) {
    let raw = 'Erreur de lancement.';
    if (!err) raw = 'Erreur inconnue.';
    else if (typeof err === 'string') raw = err;
    else if (err.message) raw = String(err.message);
    else if (err.error) raw = typeof err.error === 'string' ? err.error : (err.error.message || raw);

    // Erreurs techniques frequentes -> message comprehensible
    if (/not iterable|Unexpected token|is not valid JSON|JSON/i.test(raw)) {
        return `La liste de fichiers de l'instance est invalide ou indisponible sur le serveur (${raw}).`;
    }
    if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|Failed to fetch|fetch failed|network/i.test(raw)) {
        return `Connexion au serveur impossible (${raw}).`;
    }
    return raw;
}

/**
 * @param {object} callbacks
 *  onUpdate({stage, percent|null, speed, eta, indeterminate})  — stages: preparing | checking | downloading | installing | starting | running
 *  onGameData(text)  onError(message)  onEnd(reason)  — onEnd est appele exactement une fois
 */
export default class LaunchSession {
    constructor(callbacks) {
        this.cb = callbacks || {};
        try {
            installRobustDownloader();   // reessais, delais longs, ecriture atomique (Google Drive)
        } catch (e) {
            console.warn('[Launcher] téléchargeur robuste indisponible, téléchargeur d\'origine utilisé :', e.message);
        }
        this.launch = new Launch();          // instance neuve a chaque lancement : pas d'ecouteurs cumules
        this.finished = false;
        this.started = false;
        this.state = { stage: 'preparing', percent: null, speed: '', eta: '', indeterminate: true };
        this.lastEmit = 0;
    }

    push(patch, force = false) {
        if (this.finished) return;
        this.state = { ...this.state, ...patch };
        const now = Date.now();
        if (!force && now - this.lastEmit < 100) {            // ~10 maj/s max, mais la derniere valeur est toujours livree
            if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.push({}, true); }, 100);
            return;
        }
        this.lastEmit = now;
        if (this.cb.onUpdate) this.cb.onUpdate({ ...this.state });
    }

    finish(reason, message) {
        if (this.finished) return;
        this.finished = true;
        if (this.timer) { clearTimeout(this.timer); this.timer = null; }
        if (this.onWindowError) {
            window.removeEventListener('unhandledrejection', this.onWindowError);
            window.removeEventListener('error', this.onWindowError);
        }
        try {
            this.launch.removeAllListeners();
            this.launch.on('error', () => { /* erreurs tardives ignorees : evite une exception non geree */ });
        } catch (e) { /* ignore */ }
        if (reason === 'error' && this.cb.onError) this.cb.onError(message);
        if (this.cb.onEnd) this.cb.onEnd(reason);
    }

    start(options) {
        const l = this.launch;
        this.push({ stage: 'preparing', indeterminate: true, percent: null }, true);

        l.on('check', (done, total) => {
            const percent = toPercent(done, total);
            this.push({ stage: 'checking', percent, indeterminate: percent === null });
        });
        l.on('progress', (done, total) => {
            const percent = toPercent(done, total);
            this.push({ stage: 'downloading', percent, indeterminate: percent === null });
            if (this.cb.onProgressRaw) this.cb.onProgressRaw(done, total);
        });
        l.on('speed', (v) => this.push({ speed: formatSpeed(v) }));
        l.on('estimated', (v) => this.push({ eta: formatEta(v) }));
        l.on('extract', () => this.push({ stage: 'installing', indeterminate: true, percent: null, speed: '', eta: '' }, true));
        l.on('patch', () => this.push({ stage: 'installing', indeterminate: true, percent: null, speed: '', eta: '' }, true));
        l.on('data', (text) => {
            if (!this.started) {
                this.started = true;
                this.push({ stage: 'starting', percent: 100, indeterminate: false, speed: '', eta: '' }, true);
                if (this.cb.onStarted) this.cb.onStarted();
            }
            if (this.cb.onGameData) this.cb.onGameData(text);
        });
        l.on('close', () => this.finish(this.started ? 'closed' : 'closed-early'));
        l.on('error', (err) => this.finish('error', errorMessage(err)));

        // Le moteur lance son travail dans une promesse interne : une exception (reponse serveur invalide,
        // Java introuvable...) n'emet pas toujours d'evenement "error". On l'attrape ici pour ne jamais rester bloque.
        this.onWindowError = (ev) => {
            const reason = ev && (ev.reason || ev.error || ev.message);
            if (ev && ev.preventDefault) ev.preventDefault();
            this.finish('error', errorMessage(reason));
        };
        window.addEventListener('unhandledrejection', this.onWindowError);
        window.addEventListener('error', this.onWindowError);

        try {
            l.Launch(options);
        } catch (e) {
            this.finish('error', errorMessage(e));
        }
    }
}
