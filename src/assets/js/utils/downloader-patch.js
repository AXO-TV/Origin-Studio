/**
 * Origin Studio — téléchargeur robuste pour le moteur Minecraft
 *
 * Remplace UNIQUEMENT la méthode downloadFileMultiple du moteur (minecraft-java-core-azbetter), avec les mêmes
 * événements (progress / speed / estimated / error). Raisons : avec des fichiers hébergés hors du site (Google Drive),
 * le téléchargeur d'origine
 *   - abandonne si le serveur met plus de 10 s à répondre (erreur « signal is aborted without reason »),
 *   - ouvre 30 connexions en parallèle, ce que Google ralentit ou refuse,
 *   - enregistre une page d'erreur (HTTP 403...) comme si c'était le fichier, ou laisse un fichier partiel que le
 *     launcher considère ensuite comme présent.
 * Ici : délais plus longs, réessais, limite de connexions par hôte, écriture dans un fichier .part renommé seulement
 * si le téléchargement est complet, et arrêt du lancement si un fichier indispensable est impossible à télécharger.
 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
    attempts: 4,
    backoffMs: [1000, 3000, 8000],
    minHeadersTimeoutMs: 60000,   // délai avant la réponse du serveur
    stallTimeoutMs: 60000,        // délai sans aucune donnée reçue
    hostLimits: { 'googleapis.com': 6, 'googleusercontent.com': 6, 'drive.google.com': 6 },
    tolerateTypes: ['Assets'],    // un son ou une icône manquant n'empêche pas de jouer
};
let settings = { ...DEFAULTS };

/** Réservé aux tests. */
export function configureDownloader(options) {
    settings = { ...settings, ...options };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function hostOf(url) {
    try { return new URL(url).hostname; } catch (e) { return ''; }
}

function limitFor(host) {
    for (const [key, value] of Object.entries(settings.hostLimits)) {
        if (host.includes(key)) return value;
    }
    return Infinity;
}

class AttemptError extends Error {
    constructor(message, retry = true) { super(message); this.retry = retry; }
}

async function attemptDownload(file, timeoutMs, state) {
    const tmp = `${file.path}.part`;
    let writer = null;
    let counted = 0;
    let stallTimer = null;
    const controller = new AbortController();
    const abortWith = (message) => controller.abort(new Error(message));
    const headersTimer = setTimeout(() => abortWith('le serveur ne répond pas'), Math.max(timeoutMs, settings.minHeadersTimeoutMs));

    try {
        let response;
        try {
            response = await fetch(file.url, { signal: controller.signal });
        } finally {
            clearTimeout(headersTimer);
        }

        if (!response.ok) {
            // 403/429 : limite de débit de Google, 5xx : panne passagère -> on réessaie. 404, 401... : inutile.
            throw new AttemptError(`HTTP ${response.status}`, [403, 408, 429].includes(response.status) || response.status >= 500);
        }

        writer = fs.createWriteStream(tmp, { flags: 'w', mode: 0o777 });
        let writerError = null;
        writer.on('error', (e) => { writerError = e; });

        const reader = response.body.getReader();
        let received = 0;
        const armStall = () => {
            clearTimeout(stallTimer);
            stallTimer = setTimeout(() => abortWith('téléchargement bloqué (aucune donnée reçue)'), settings.stallTimeoutMs);
        };
        armStall();

        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            armStall();
            if (writerError) throw new AttemptError(`écriture impossible (${writerError.message})`, false);
            received += value.length;
            counted += value.length;
            state.downloaded += value.length;
            state.emitProgress(file.type);
            if (!writer.write(value)) await new Promise((resolve) => writer.once('drain', resolve));
        }
        clearTimeout(stallTimer);

        await new Promise((resolve, reject) => { writer.end((e) => (e ? reject(e) : resolve())); });
        writer = null;

        // Contrôle de taille (sauf contenu compressé, dont la taille réelle diffère légitimement)
        if (file.size > 0 && !response.headers.get('content-encoding') && received !== file.size) {
            throw new AttemptError(`taille reçue ${received} au lieu de ${file.size}`);
        }

        fs.renameSync(tmp, file.path);
        return null;
    } catch (error) {
        clearTimeout(stallTimer);
        if (writer) writer.destroy();
        try { fs.unlinkSync(tmp); } catch (e) { /* déjà absent */ }
        state.downloaded = Math.max(0, state.downloaded - counted);   // la progression ne compte que ce qui est gardé
        throw error instanceof AttemptError ? error : new AttemptError(error && error.message ? error.message : String(error));
    }
}

async function downloadWithRetries(file, timeoutMs, state) {
    let reason = 'erreur inconnue';
    for (let attempt = 1; attempt <= settings.attempts; attempt++) {
        try {
            await attemptDownload(file, timeoutMs, state);
            return null;
        } catch (error) {
            reason = error.message;
            if (!error.retry || attempt === settings.attempts) break;
            await sleep(settings.backoffMs[Math.min(attempt - 1, settings.backoffMs.length - 1)]);
        }
    }
    return reason;
}

export async function robustDownload(emitter, files, size, limit = 1, timeout = 10000) {
    const state = {
        downloaded: 0,
        emitProgress: (type) => emitter.emit('progress', state.downloaded, size, type),
    };
    const failures = [];
    let before = 0;
    let start = Date.now();
    const speeds = [];

    const ticker = setInterval(() => {
        const seconds = Math.max(0.001, (Date.now() - start) / 1000);
        if (speeds.length >= 5) speeds.shift();
        speeds.push(Math.max(0, state.downloaded - before) / seconds);
        const average = speeds.reduce((a, b) => a + b, 0) / speeds.length;
        emitter.emit('speed', average);
        if (average > 0) emitter.emit('estimated', Math.max(0, (size - state.downloaded) / average));
        start = Date.now();
        before = state.downloaded;
    }, 500);

    try {
        const pending = [...files];
        const active = {};
        const maxParallel = Math.max(1, Math.min(limit || 1, pending.length || 1));

        await new Promise((resolve) => {
            let running = 0;
            const pump = () => {
                while (running < maxParallel) {
                    const index = pending.findIndex((f) => (active[hostOf(f.url)] || 0) < limitFor(hostOf(f.url)));
                    if (index === -1) break;
                    const file = pending.splice(index, 1)[0];
                    const host = hostOf(file.url);
                    active[host] = (active[host] || 0) + 1;
                    running++;
                    (async () => {
                        try {
                            if (!fs.existsSync(file.folder)) fs.mkdirSync(file.folder, { recursive: true, mode: 0o777 });
                            const reason = await downloadWithRetries(file, timeout, state);
                            if (reason) failures.push({ file, reason });
                        } catch (e) {
                            failures.push({ file, reason: e && e.message ? e.message : String(e) });
                        } finally {
                            active[host]--;
                            running--;
                            pump();
                        }
                    })();
                }
                if (running === 0 && pending.length === 0) resolve();
            };
            if (pending.length === 0) resolve(); else pump();
        });
    } finally {
        clearInterval(ticker);
    }

    const fatal = failures.filter((f) => !settings.tolerateTypes.includes(f.file.type));
    if (fatal.length > 0) {
        const name = path.basename(fatal[0].file.path);
        const more = fatal.length > 1 ? ` (et ${fatal.length - 1} autre(s))` : '';
        const message = `Téléchargement impossible : ${name} — ${fatal[0].reason}${more}`;
        const error = new Error(message);
        emitter.emit('error', error);
        throw error;   // interrompt le lancement : sans ce fichier le jeu ne démarrerait pas correctement
    }
}

let installed = false;

/** Branche le téléchargeur robuste sur le moteur (une seule fois). */
export function installRobustDownloader() {
    if (installed) return;
    installed = true;
    const engineDir = path.dirname(require.resolve('minecraft-java-core-azbetter'));
    const Downloader = require(path.join(engineDir, 'utils', 'Downloader.js')).default;
    Downloader.prototype.downloadFileMultiple = function (files, size, limit, timeout) {
        return robustDownload(this, files, size, limit, timeout);
    };
}
